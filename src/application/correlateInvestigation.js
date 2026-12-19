import { getSetting } from '../infrastructure/settings.js';
import { enabledAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { searchedAssets, matchesResult, mentionItem } from '../infrastructure/breach/sources/darkwebSearch.js';
import { evaluateExposure } from './breachExposure.js';
import { recordExposure } from './recordExposure.js';

/**
 * Match a dark-web investigation's search results against the monitored
 * assets, so a mention an operator found by hand becomes the same dark-web
 * incident — and the same alert, triage and report entry — as one the
 * scheduled search finds.
 *
 * The rule is the scheduled search's own: a result counts only when its title
 * or address names the asset, and the incident is one per asset and onion host,
 * so the two fold together rather than raise a second incident. The incident
 * remembers which investigation found it. Nothing is opened or read here.
 *
 * Part of the Breach Monitor: with it off, nothing is matched.
 */

export const INVESTIGATION_SOURCE = 'investigation';

const defaults = { getSetting, enabledAssets, recordExposure };

/**
 * @param {number} investigationId
 * @param {Array<{ url: string, title: string, engine: string, hostLabel?: string|null }>} results
 * @param {Partial<typeof defaults>} [deps]
 * @returns {Promise<{ matched: number, incidentIds: number[], skipped?: string }>}
 */
export async function correlateInvestigation(investigationId, results, deps = {}) {
    const d = { ...defaults, ...deps };
    if (!(await d.getSetting('breachMonitor.enabled'))) return { matched: 0, incidentIds: [], skipped: 'breach monitor off' };
    if (!Array.isArray(results) || results.length === 0) return { matched: 0, incidentIds: [] };

    const assets = searchedAssets(await d.enabledAssets());
    const matches = [];
    for (const asset of assets) {
        for (const result of results) {
            if (!matchesResult(asset, result)) continue;
            const item = {
                ...mentionItem(asset, result),
                reason: `Named in a result of dark-web investigation #${investigationId}, found through ${result.engine}`,
                investigationId,
            };
            matches.push(...evaluateExposure([asset], [item], { sourceName: INVESTIGATION_SOURCE }));
        }
    }
    if (matches.length === 0) return { matched: 0, incidentIds: [] };

    const { incidents } = await d.recordExposure(matches);
    const incidentIds = [...new Set(incidents.map(i => i.id))];
    return { matched: incidentIds.length, incidentIds };
}
