import { collectableSurfaceSources } from '../infrastructure/recon/surfaceSourceRegistry.js';
import { enabledAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { startRun, finishRun } from '../infrastructure/recon/reconRunStore.js';
import { reconcileSurface } from '../infrastructure/recon/surfaceStore.js';
import { sendSurfaceAlerts } from './sendSurfaceAlerts.js';
import { getSetting } from '../infrastructure/settings.js';
import { AssetKind, AssetOwnership } from '../domain/enums/AssetKind.js';
import { SourceRateLimited } from '../infrastructure/recon/surface/sourceErrors.js';
import logger from '../infrastructure/logger.js';

/**
 * Collect the attack surface of every owned domain from the passive sources,
 * and record what appeared and what disappeared since the last run.
 *
 * Opt-in (`reconMonitor.surfaceEnabled`). Only owned domains: a third-party
 * domain is never a recon target. Sources run in registry order for each
 * domain, and each sees what the earlier ones found (a ports source needs the
 * subdomains the CT source just listed).
 *
 * Redundant sources add, they never subtract: what any source found is always
 * recorded (the first source, in registry order, owns an item two of them
 * report). A kind has its missing items marked removed only when every source
 * that reports it answered for that domain, with data. A source that failed, or
 * that said a kind is `unavailable` (answered, but has nothing to say, like a
 * registry that redacts nameservers), leaves that kind's existing items alone,
 * so an outage or a gap never reads as the surface shrinking.
 *
 * A source may return `Item[]` or `{ items, unavailable, truncated }`, `unavailable`
 * mapping a kind to the reason it has no data and `truncated` listing what a cap cut
 * (`captures`, `urls`; recorded on the run, not an error). A source flagged
 * `accumulates` (an archive: it does not forget) has its items upserted but its kinds
 * are never reconciled for removal, whatever the outcome. That is not an error: the run
 * stays `ok` and lists it in `summary.unavailable`. A `SourceRateLimited`
 * stops that source for the rest of the run.
 *
 * Owed registration alerts are sent at the end, read from the database.
 *
 * @param {{ onProgress?: (p: object) => Promise<void> }} [options]
 * @param {object} [deps]
 */
export async function runSurfaceScan({ onProgress } = {}, deps = {}) {
    const d = {
        getSetting,
        collectableSurfaceSources,
        enabledAssets,
        startRun,
        finishRun,
        reconcileSurface,
        sendSurfaceAlerts,
        ...deps,
    };
    if (!(await d.getSetting('reconMonitor.surfaceEnabled'))) return { skipped: 'surface collection is off' };

    const [sources, assets] = await Promise.all([d.collectableSurfaceSources(), d.enabledAssets()]);
    const domains = assets.filter(a => a.kind === AssetKind.DOMAIN && a.ownership === AssetOwnership.OWNED);
    if (sources.length === 0 || domains.length === 0) {
        logger.info({ sources: sources.length, domains: domains.length }, 'Surface scan skipped (nothing to do)');
        return { skipped: 'nothing to do', sources: sources.length, domains: domains.length };
    }

    const run = await d.startRun('surface');
    const progress = { runId: run.id, domains: domains.length, done: 0, added: 0, removed: 0, errors: [] };
    const unavailable = [];
    const truncated = [];
    const stopped = new Set();
    const accumulating = new Set(sources.filter(s => s.accumulates).flatMap(s => s.kinds));
    let archivedAdded = 0;
    let answered = 0;

    try {
        for (const asset of domains) {
            const found = new Map();
            const withheld = new Set();
            for (const source of sources) {
                if (stopped.has(source.name)) {
                    for (const kind of source.kinds) withheld.add(kind);
                    continue;
                }
                try {
                    const result = await source.collect(asset, { known: [...found.values()] });
                    const items = Array.isArray(result) ? result : (result?.items ?? []);
                    for (const item of items) {
                        if (!source.kinds.includes(item.kind)) continue;
                        const key = `${item.kind}\u0000${item.value}`;
                        if (!found.has(key)) found.set(key, { ...item, source: source.name });
                    }
                    for (const [kind, reason] of Object.entries(Array.isArray(result) ? {} : (result?.unavailable ?? {}))) {
                        if (!source.kinds.includes(kind)) continue;
                        withheld.add(kind);
                        unavailable.push({ domain: asset.value, source: source.name, kind, reason });
                    }
                    for (const what of Array.isArray(result) ? [] : (result?.truncated ?? [])) {
                        truncated.push({ domain: asset.value, source: source.name, what });
                    }
                    answered += 1;
                } catch (err) {
                    for (const kind of source.kinds) withheld.add(kind);
                    if (err instanceof SourceRateLimited) stopped.add(source.name);
                    progress.errors.push(`${source.name} for ${asset.value}: ${err.message}`);
                    logger.warn({ err: err.message, source: source.name, assetId: asset.id }, 'Surface source failed');
                }
            }

            const kinds = [...new Set(sources.flatMap(s => s.kinds))].filter(k => !withheld.has(k) && !accumulating.has(k));
            const items = [...found.values()];
            if (kinds.length > 0 || items.length > 0) {
                const outcome = await d.reconcileSurface({ assetId: asset.id, runId: run.id, kinds, items });
                const archived = outcome.added.filter(item => accumulating.has(item.kind)).length;
                archivedAdded += archived;
                progress.added += outcome.added.length - archived;
                progress.removed += outcome.removed.length;
            }
            progress.done += 1;
            if (onProgress) await onProgress({ ...progress });
        }
    } catch (err) {
        await d.finishRun(run.id, { status: 'failed', summary: progress, error: err.message });
        throw err;
    }

    const status = progress.errors.length === 0 ? 'ok' : answered > 0 ? 'partial' : 'failed';
    await d.finishRun(run.id, {
        status,
        summary: { domains: domains.length, added: progress.added, removed: progress.removed, errors: progress.errors.length, unavailable, truncated, archivedAdded },
        error: progress.errors.length ? progress.errors.slice(0, 5).join('; ') : null,
    });
    try {
        await d.sendSurfaceAlerts({ runId: run.id });
    } catch (err) {
        // The alerts stay owed in the database and go out with the next run.
        logger.error({ err: err.message }, 'Sending registration alerts failed');
    }
    logger.info({ runId: run.id, status, added: progress.added, removed: progress.removed }, 'Surface scan complete');
    return { runId: run.id, status, domains: domains.length, added: progress.added, removed: progress.removed, errors: progress.errors };
}
