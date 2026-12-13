import { ingest } from '../infrastructure/breach/sources/manualImport.js';
import { enabledAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { evaluateExposure } from './breachExposure.js';
import { recordExposure } from './recordExposure.js';
import logger from '../infrastructure/logger.js';

/**
 * The manual-import path: an operator submits a page/dump, Atalaia matches it
 * against the monitored assets, records findings and raises incidents.
 *
 * Matching is breachExposure's job; persisting findings, deduplicating incidents
 * and alerting is recordExposure's (shared with the vendor collect cycle). This
 * keeps "what matched" apart from "what to do about it", exactly as the
 * vulnerability pipeline keeps exposure from alerting.
 *
 * @param {{ sourceUrl?: string, content?: string, html?: string }} payload
 * @param {string} submittedBy  Audit actor (logged, never stored on the finding)
 * @returns {Promise<{ items: number, findings: object[], incidents: object[] }>}
 */
export async function importBreachContent(payload, submittedBy) {
    const items = ingest(payload);
    if (items.length === 0) return { items: 0, findings: [], incidents: [] };

    const assets = await enabledAssets();
    const proto = evaluateExposure(assets, items, { sourceName: 'manual', sourceTier: 'standard' });
    const { findings, incidents } = await recordExposure(proto);

    // Counts and actors only — never the matched content.
    logger.info(
        { items: items.length, findings: findings.length, incidents: incidents.length, submittedBy },
        'Breach content imported'
    );
    return { items: items.length, findings, incidents };
}
