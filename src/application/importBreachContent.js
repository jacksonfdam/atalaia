import { ingest } from '../infrastructure/breach/sources/manualImport.js';
import { enabledAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { evaluateExposure } from './breachExposure.js';
import { createFinding } from '../infrastructure/breach/breachFindingStore.js';
import logger from '../infrastructure/logger.js';

/**
 * The manual-import path: an operator submits a page/dump, Atalaia matches it
 * against the monitored assets and records what it found.
 *
 * Findings are persisted here; raising/escalating incidents and notifying is
 * recordExposure's job (shared with the vendor collect cycle), wired in on top
 * of these findings. This keeps "what matched" and "what to do about it" apart,
 * exactly as the vulnerability pipeline keeps exposure from alerting.
 *
 * @param {{ sourceUrl?: string, content?: string, html?: string }} payload
 * @param {string} submittedBy  Audit actor (logged, never stored on the finding)
 * @returns {Promise<{ items: number, findings: import('../domain/entities/BreachFinding.js').default[] }>}
 */
export async function importBreachContent(payload, submittedBy) {
    const items = ingest(payload);
    if (items.length === 0) return { items: 0, findings: [] };

    const assets = await enabledAssets();
    const proto = evaluateExposure(assets, items, { sourceName: 'manual', sourceTier: 'standard' });

    const findings = [];
    for (const match of proto) {
        const finding = await createFinding({
            assetId: match.assetId,
            assetKind: match.assetKind,
            assetValue: match.assetValue,
            sourceName: match.sourceName,
            sourceRef: match.sourceRef,
            matchKind: match.matchKind,
            verdict: match.verdict,
            reason: match.reason,
            evidenceHint: match.evidenceHint,
            evidence: match.rawEvidence,
            severity: match.severity,
            observedAt: new Date().toISOString(),
        });
        findings.push(finding);
    }

    // Counts and actors only — never the matched content.
    logger.info(
        { items: items.length, findings: findings.length, submittedBy },
        'Breach content imported'
    );
    return { items: items.length, findings };
}
