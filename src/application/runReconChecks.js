import { getSetting } from '../infrastructure/settings.js';
import { enabledAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { startRun, finishRun } from '../infrastructure/recon/reconRunStore.js';
import { listSurface } from '../infrastructure/recon/surfaceStore.js';
import { applyResults, openSubjects, markNotified, owedAlerts } from '../infrastructure/recon/reconCheckStore.js';
import { CHECK_FAMILIES, SEVERITY_RANK } from '../infrastructure/recon/checks/checkRegistry.js';
import { resolverFromSettings } from '../infrastructure/recon/checks/dnsResolver.js';
import { createProbe } from '../infrastructure/recon/checks/httpProbe.js';
import { NEEDS_PROBE } from '../infrastructure/recon/checks/takeover.js';
import { notifyReconCheck } from '../infrastructure/notifiers/reconNotify.js';
import { AssetKind, AssetOwnership } from '../domain/enums/AssetKind.js';
import logger from '../infrastructure/logger.js';

/** The most hosts one domain's takeover check evaluates; hosts with an open finding are kept first. */
const MAX_HOSTS = 1000;

const loadFamilies = () =>
    Promise.all(CHECK_FAMILIES.map(async f => ({ family: f.family, evaluate: (await f.load()).evaluate })));

/**
 * Run the recon checks on every owned domain: evaluate each check family,
 * apply what it found to the findings (open, refresh, reopen, clear), and alert
 * on the findings worth an alert.
 *
 * The hosts a domain's takeover check looks at are its known subdomains plus
 * every host that still has an open finding, so a finding is cleared by proof
 * rather than by a host dropping out of the inventory. A family that throws is
 * an error for that domain and never blocks the other; its results are not
 * applied, so a failure can never clear anything.
 *
 * Only `confirmed` findings at or above `reconMonitor.notifyMinSeverity` alert,
 * once: `notified_at` is set when a send was attempted, even if every channel failed.
 *
 * @param {{ onProgress?: (p: object) => Promise<void> | void }} [options]
 * @param {object} [deps]
 */
export async function runReconChecks({ onProgress } = {}, deps = {}) {
    const d = {
        getSetting,
        enabledAssets,
        startRun,
        finishRun,
        listSurface,
        openSubjects,
        applyResults,
        resolverFromSettings,
        createProbe,
        owedAlerts,
        notifyReconCheck,
        markNotified,
        loadFamilies,
        ...deps,
    };

    if (!(await d.getSetting('reconMonitor.checksEnabled'))) return { skipped: 'checks are off' };

    const assets = await d.enabledAssets();
    const domains = assets.filter(a => a.kind === AssetKind.DOMAIN && a.ownership === AssetOwnership.OWNED);
    if (domains.length === 0) {
        logger.info('Recon checks skipped (no owned domain)');
        return { skipped: 'nothing to do', domains: 0 };
    }

    const run = await d.startRun('checks');
    const progress = { runId: run.id, domains: domains.length, done: 0, opened: 0, reopened: 0, resolved: 0, errors: [] };
    const perDomain = {};
    let answered = 0;

    // Built after the run is recorded: a setting that cannot be used (a mistyped resolver)
    // must leave a failed run with its reason, not a job that dies with no trace.
    let resolver, families, probe, threshold;
    try {
        const [builtResolver, loadedFamilies, probeOn, minSeverity] = await Promise.all([
            d.resolverFromSettings(),
            d.loadFamilies(),
            d.getSetting('reconMonitor.takeoverHttpProbe'),
            d.getSetting('reconMonitor.notifyMinSeverity'),
        ]);
        resolver = builtResolver;
        families = loadedFamilies;
        probe = probeOn ? d.createProbe() : undefined;
        threshold = SEVERITY_RANK[String(minSeverity).toUpperCase()] ?? SEVERITY_RANK.HIGH;
    } catch (err) {
        const message = `could not set up the checks: ${err.message}`;
        await d.finishRun(run.id, { status: 'failed', summary: { domains: {} }, error: message });
        logger.error({ err: err.message }, 'Recon checks could not start');
        return { runId: run.id, status: 'failed', domains: domains.length, opened: 0, reopened: 0, resolved: 0, errors: [message] };
    }

    try {
        for (const asset of domains) {
            const [inventory, open] = await Promise.all([
                d.listSurface({ assetId: asset.id, kind: 'subdomain' }),
                d.openSubjects(asset.id, 'takeover'),
            ]);
            const hosts = [...new Set([...open, ...inventory.map(i => i.value)])].slice(0, MAX_HOSTS);

            const settled = await Promise.allSettled(families.map(f => f.evaluate(asset, { resolver, hosts, probe })));
            const results = [];
            const failed = new Set();
            settled.forEach((outcome, i) => {
                const { family } = families[i];
                if (outcome.status === 'fulfilled') {
                    results.push(...outcome.value);
                    answered += 1;
                } else {
                    failed.add(family);
                    progress.errors.push(`${family} for ${asset.value}: ${outcome.reason?.message ?? outcome.reason}`);
                    logger.warn({ err: outcome.reason?.message, family, assetId: asset.id }, 'Recon check family failed');
                }
            });

            const entry = {
                hosts: hosts.length,
                needsProbe: results.filter(r => r.state === 'unknown' && r.reason === NEEDS_PROBE).length,
                unknown: 0,
                opened: 0,
                reopened: 0,
                resolved: 0,
            };
            for (const { family } of families) {
                entry[family] = failed.has(family)
                    ? 'error'
                    : family === 'takeover'
                      ? hosts.length === 0 ? 'no subdomain inventory' : 'checked'
                      : 'ok';
            }

            if (failed.size < families.length) {
                try {
                    const outcome = await d.applyResults({ assetId: asset.id, results, alertThreshold: threshold });
                    entry.unknown = outcome.unknown;
                    entry.opened = outcome.opened.length;
                    entry.reopened = outcome.reopened.length;
                    entry.resolved = outcome.resolved;
                    progress.opened += outcome.opened.length;
                    progress.reopened += outcome.reopened.length;
                    progress.resolved += outcome.resolved;

                } catch (err) {
                    progress.errors.push(`store for ${asset.value}: ${err.message}`);
                    logger.error({ err: err.message, assetId: asset.id }, 'Could not record recon check results');
                }
            }

            perDomain[asset.value] = entry;
            progress.done += 1;
            if (onProgress) await onProgress({ ...progress });
        }
    } catch (err) {
        await d.finishRun(run.id, { status: 'failed', summary: { domains: perDomain }, error: err.message });
        throw err;
    }

    // Alerts are drained from the database, not from this run's results: the ones this run
    // found, and any a run that died after its commit left owed. One finding failing never
    // stops the rest, and a send that was attempted is not retried (notified_at is the guard).
    try {
        for (const found of await d.owedAlerts()) {
            let channels = [];
            try {
                channels = await d.notifyReconCheck(found);
            } catch (err) {
                logger.error({ err: err.message, check: found.id }, 'Recon check alert failed');
            }
            try {
                await d.markNotified(found.id, channels);
            } catch (err) {
                progress.errors.push(`alert bookkeeping for check ${found.id}: ${err.message}`);
                logger.error({ err: err.message, check: found.id }, 'Could not record a recon check alert');
            }
        }
    } catch (err) {
        progress.errors.push(`alerts: ${err.message}`);
        logger.error({ err: err.message }, 'Could not read the owed recon check alerts');
    }

    const status = progress.errors.length === 0 ? 'ok' : answered > 0 ? 'partial' : 'failed';
    await d.finishRun(run.id, {
        status,
        summary: { domains: perDomain, opened: progress.opened, reopened: progress.reopened, resolved: progress.resolved, errors: progress.errors.length },
        error: progress.errors.length ? progress.errors.slice(0, 5).join('; ') : null,
    });
    logger.info({ runId: run.id, status, opened: progress.opened, reopened: progress.reopened, resolved: progress.resolved }, 'Recon checks complete');
    return {
        runId: run.id,
        status,
        domains: domains.length,
        opened: progress.opened,
        reopened: progress.reopened,
        resolved: progress.resolved,
        errors: progress.errors,
    };
}
