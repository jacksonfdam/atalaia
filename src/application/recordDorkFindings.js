import { upsertFinding } from '../infrastructure/recon/dorkFindingStore.js';
import { notifyReconFinding } from '../infrastructure/notifiers/reconNotify.js';
import { getSetting } from '../infrastructure/settings.js';
import logger from '../infrastructure/logger.js';

/**
 * Persist a batch of proto findings and alert on the genuinely new exposures.
 *
 * Alerts fire only on an inserted finding (a new (asset, template, url)) at or
 * above the configured severity threshold — never on a re-sighting, so a scan of
 * an unchanged surface sends nothing. The store encrypts the snippet; only the
 * masked hint reaches the alert.
 *
 * @param {Array<object>} protoFindings
 * @returns {Promise<{ findings: number, inserted: number, notified: number }>}
 */
const RANK = { UNKNOWN: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

export async function recordDorkFindings(protoFindings) {
    const proto = protoFindings ?? [];
    if (proto.length === 0) return { findings: 0, inserted: 0, notified: 0 };

    const threshold = RANK[String(await getSetting('reconMonitor.notifyMinSeverity')).toUpperCase()] ?? RANK.HIGH;

    let inserted = 0;
    let notified = 0;
    for (const p of proto) {
        const { finding, inserted: isNew } = await upsertFinding(p);
        if (!isNew) continue;
        inserted += 1;
        if ((RANK[finding.severity] ?? 0) >= threshold) {
            await notifyReconFinding(finding);
            notified += 1;
        }
    }

    logger.info({ findings: proto.length, inserted, notified }, 'Recorded dork findings');
    return { findings: proto.length, inserted, notified };
}
