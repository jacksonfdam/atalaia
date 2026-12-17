import { collectableSources } from '../infrastructure/breach/breachSourceRegistry.js';
import { enabledAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { loadStackProfile } from './loadStackProfile.js';
import { stackTechnologyAssets } from './vendorBreachAssets.js';
import { evaluateExposure } from './breachExposure.js';
import { recordExposure } from './recordExposure.js';
import { recordRun } from '../infrastructure/breach/breachSourceState.js';
import logger from '../infrastructure/logger.js';

/**
 * The vendor collection cycle: ask each enabled, configured vendor about the
 * monitored assets, match what comes back, record findings and raise incidents.
 *
 * Each source runs under allSettled, so one vendor being down or rate-limited
 * never blocks the others — the same resilience the feed cycle has. The vendor
 * runs the restricted collection; Atalaia only queries and correlates.
 *
 * The public disclosure source also lists breached services; those that are in the
 * stack are matched through TECHNOLOGY assets (vendorBreachAssets.js).
 *
 * @param {{ onProgress?: (p: object) => Promise<void> }} [options]
 * @returns {Promise<{ sources: number, items: number, findings: number, incidents: number }>}
 */
export async function collectBreachData({ onProgress } = {}) {
    const [sources, assets] = await Promise.all([collectableSources(), enabledAssets()]);

    if (assets.length === 0 || sources.length === 0) {
        logger.info({ sources: sources.length, assets: assets.length }, 'Breach collection skipped (nothing to do)');
        return { sources: sources.length, items: 0, findings: 0, incidents: 0 };
    }

    const progress = { sources: sources.length, done: 0, items: 0, findings: 0, incidents: 0, errors: [] };

    const results = await Promise.allSettled(
        sources.map(async source => {
            const fetched = await source.fetch(assets);
            // A source that lists breached services (`candidates`) is read against
            // the stack: the ones you ship with become TECHNOLOGY assets to match.
            const hasServices = fetched.some(item => item.candidates?.length);
            const stackAssets = hasServices ? await stackTechnologyAssets(fetched, await loadStackProfile()) : [];
            const proto = evaluateExposure([...assets, ...stackAssets], fetched, { sourceName: source.name, sourceTier: source.tier });
            const recorded = await recordExposure(proto);
            return { source: source.name, items: fetched.length, findings: recorded.findings.length, incidents: recorded.incidents.length };
        })
    );

    for (const [index, result] of results.entries()) {
        progress.done += 1;
        if (result.status === 'fulfilled') {
            progress.items += result.value.items;
            progress.findings += result.value.findings;
            progress.incidents += result.value.incidents;
        } else {
            progress.errors.push(String(result.reason?.message ?? result.reason));
            logger.error({ err: result.reason, source: sources[index].name }, 'A breach source failed');
        }
        await saveOutcome(sources[index].name, result);
        if (onProgress) await onProgress({ ...progress });
    }

    logger.info(
        { sources: progress.sources, items: progress.items, findings: progress.findings, incidents: progress.incidents },
        'Breach collection complete'
    );
    return { sources: progress.sources, items: progress.items, findings: progress.findings, incidents: progress.incidents };
}

/** What a settled source run says about the source. */
function outcomeOf(result) {
    if (result.status === 'rejected') {
        return { state: 'failed', items: 0, error: String(result.reason?.message ?? result.reason) };
    }
    const items = result.value.items;
    return { state: items > 0 ? 'ok' : 'EMPTY', items, error: null };
}

/** Recording an outcome is best-effort: it never takes the cycle down. */
async function saveOutcome(name, result) {
    try {
        await recordRun(name, outcomeOf(result));
    } catch (err) {
        logger.warn({ err, source: name }, 'Failed to record a breach source run outcome');
    }
}
