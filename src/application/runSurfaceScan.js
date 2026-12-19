import { collectableSurfaceSources } from '../infrastructure/recon/surfaceSourceRegistry.js';
import { enabledAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { startRun, finishRun } from '../infrastructure/recon/reconRunStore.js';
import { reconcileSurface } from '../infrastructure/recon/surfaceStore.js';
import { getSetting } from '../infrastructure/settings.js';
import { AssetKind, AssetOwnership } from '../domain/enums/AssetKind.js';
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
 * A kind is reconciled — its missing items marked removed — only when every
 * source that reports it answered for that domain. A source that failed leaves
 * its kinds as they were, so an outage never reads as the surface shrinking.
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
    let answered = 0;

    try {
        for (const asset of domains) {
            const found = new Map();
            const failedKinds = new Set();
            for (const source of sources) {
                try {
                    const items = await source.collect(asset, { known: [...found.values()] });
                    for (const item of items) {
                        if (!source.kinds.includes(item.kind)) continue;
                        found.set(`${item.kind}\u0000${item.value}`, { ...item, source: source.name });
                    }
                    answered += 1;
                } catch (err) {
                    for (const kind of source.kinds) failedKinds.add(kind);
                    progress.errors.push(`${source.name} for ${asset.value}: ${err.message}`);
                    logger.warn({ err: err.message, source: source.name, assetId: asset.id }, 'Surface source failed');
                }
            }

            const kinds = [...new Set(sources.flatMap(s => s.kinds))].filter(k => !failedKinds.has(k));
            if (kinds.length > 0) {
                const outcome = await d.reconcileSurface({
                    assetId: asset.id,
                    runId: run.id,
                    kinds,
                    items: [...found.values()].filter(item => kinds.includes(item.kind)),
                });
                progress.added += outcome.added.length;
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
        summary: { domains: domains.length, added: progress.added, removed: progress.removed, errors: progress.errors.length },
        error: progress.errors.length ? progress.errors.slice(0, 5).join('; ') : null,
    });
    logger.info({ runId: run.id, status, added: progress.added, removed: progress.removed }, 'Surface scan complete');
    return { runId: run.id, status, domains: domains.length, added: progress.added, removed: progress.removed, errors: progress.errors };
}
