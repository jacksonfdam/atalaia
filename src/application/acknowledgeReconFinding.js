import { Status } from '../domain/enums/Status.js';
import { getFinding, setStatus } from '../infrastructure/recon/dorkFindingStore.js';
import logger from '../infrastructure/logger.js';

/**
 * Acknowledge a recon finding (OPEN → ACKNOWLEDGED). A finding carries its
 * lifecycle directly (no separate incident), so this guards the transition and
 * stamps the status — the same split as acknowledgeIncident, one layer thinner.
 *
 * @param {number|string} id
 * @param {string} changedBy
 * @returns {Promise<object>} the updated finding
 */
export async function acknowledgeReconFinding(id, changedBy) {
    const finding = await getFinding(id);
    if (!finding) throw new Error(`Recon finding ${id} not found`);
    if (finding.status !== Status.OPEN) {
        throw new Error(`Finding ${id} is ${finding.status}, cannot acknowledge`);
    }
    const updated = await setStatus(id, Status.ACKNOWLEDGED);
    logger.info({ finding: id, changedBy, to: Status.ACKNOWLEDGED }, 'Recon finding acknowledged');
    return updated;
}
