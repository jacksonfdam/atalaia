import { Status } from '../domain/enums/Status.js';
import { getFinding, setStatus } from '../infrastructure/recon/dorkFindingStore.js';
import logger from '../infrastructure/logger.js';

/**
 * Resolve a recon finding (OPEN or ACKNOWLEDGED → RESOLVED). A later re-sighting
 * upserts observed_at only and leaves RESOLVED alone, so resolving is final
 * unless an operator re-opens it deliberately.
 *
 * @param {number|string} id
 * @param {string} changedBy
 * @returns {Promise<object>} the updated finding
 */
export async function resolveReconFinding(id, changedBy) {
    const finding = await getFinding(id);
    if (!finding) throw new Error(`Recon finding ${id} not found`);
    if (finding.status === Status.RESOLVED) {
        throw new Error(`Finding ${id} is already RESOLVED`);
    }
    const updated = await setStatus(id, Status.RESOLVED);
    logger.info({ finding: id, changedBy, to: Status.RESOLVED }, 'Recon finding resolved');
    return updated;
}
