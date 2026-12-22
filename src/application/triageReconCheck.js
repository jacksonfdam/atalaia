import { Status } from '../domain/enums/Status.js';
import { getCheck, setStatus } from '../infrastructure/recon/reconCheckStore.js';
import logger from '../infrastructure/logger.js';

/**
 * Triage a recon check, with the same guards and errors as a recon finding:
 * "not found" for an unknown id, anything else for a transition that is not allowed.
 *
 * Acknowledging moves OPEN to ACKNOWLEDGED. Resolving by hand is final: the
 * finding is stamped `resolved_by = 'operator'`, so a later run that still sees
 * the problem leaves it resolved (an accepted risk), where an auto-cleared
 * finding would reopen.
 */

/**
 * @param {number|string} id
 * @param {string} changedBy
 */
export async function acknowledgeReconCheck(id, changedBy) {
    const check = await getCheck(id);
    if (!check) throw new Error(`Recon check ${id} not found`);
    if (check.status !== Status.OPEN) throw new Error(`Check ${id} is ${check.status}, cannot acknowledge`);
    const updated = await setStatus(id, Status.ACKNOWLEDGED);
    logger.info({ check: id, changedBy, to: Status.ACKNOWLEDGED }, 'Recon check acknowledged');
    return updated;
}

/**
 * @param {number|string} id
 * @param {string} changedBy
 */
export async function resolveReconCheck(id, changedBy) {
    const check = await getCheck(id);
    if (!check) throw new Error(`Recon check ${id} not found`);
    if (check.status === Status.RESOLVED) throw new Error(`Check ${id} is already RESOLVED`);
    const updated = await setStatus(id, Status.RESOLVED, { resolvedBy: 'operator' });
    logger.info({ check: id, changedBy, to: Status.RESOLVED }, 'Recon check resolved');
    return updated;
}
