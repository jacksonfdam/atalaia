import { Status } from '../domain/enums/Status.js';
import { IncidentResolution, isValidResolution } from '../domain/enums/IncidentResolution.js';
import { getIncident, updateIncidentStatus } from '../infrastructure/breach/incidentStore.js';
import logger from '../infrastructure/logger.js';

/**
 * Resolve a breach incident (OPEN or ACKNOWLEDGED → RESOLVED). Resolving stamps
 * resolvedAt via the entity, so a report can tell when exposure was closed, and
 * records how: 'fixed' by default, 'dismissed' when the operator judged it not
 * worth acting on (see dismissIncident).
 *
 * @param {number|string} id
 * @param {string} changedBy
 * @param {{ resolution?: 'fixed'|'dismissed' }} [options]
 * @returns {Promise<object>} the updated incident
 */
export async function resolveIncident(id, changedBy, { resolution = IncidentResolution.FIXED } = {}) {
    if (!isValidResolution(resolution)) throw new Error(`Invalid resolution: ${resolution}`);
    const incident = await getIncident(id);
    if (!incident) throw new Error(`Incident ${id} not found`);

    incident.updateStatus(Status.RESOLVED, changedBy);

    const updated = await updateIncidentStatus(id, {
        status: incident.status,
        statusChangedBy: incident.statusChangedBy,
        statusChangedAt: incident.statusChangedAt,
        resolvedAt: incident.resolvedAt,
        resolution,
    });

    logger.info({ incident: id, changedBy, to: Status.RESOLVED, resolution }, 'Breach incident resolved');
    return updated;
}

/**
 * Dismiss a breach incident: resolve it as not worth acting on (a false
 * positive, noise). Same transition and the same audit fields as resolving;
 * only the recorded resolution differs.
 * @param {number|string} id
 * @param {string} changedBy
 */
export function dismissIncident(id, changedBy) {
    return resolveIncident(id, changedBy, { resolution: IncidentResolution.DISMISSED });
}
