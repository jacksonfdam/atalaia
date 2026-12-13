import { Status } from '../domain/enums/Status.js';
import { getIncident, updateIncidentStatus } from '../infrastructure/breach/incidentStore.js';
import logger from '../infrastructure/logger.js';

/**
 * Resolve a breach incident (OPEN or ACKNOWLEDGED → RESOLVED). Resolving stamps
 * resolvedAt via the entity, so a report can tell when exposure was closed.
 *
 * @param {number|string} id
 * @param {string} changedBy
 * @returns {Promise<object>} the updated incident
 */
export async function resolveIncident(id, changedBy) {
    const incident = await getIncident(id);
    if (!incident) throw new Error(`Incident ${id} not found`);

    incident.updateStatus(Status.RESOLVED, changedBy);

    const updated = await updateIncidentStatus(id, {
        status: incident.status,
        statusChangedBy: incident.statusChangedBy,
        statusChangedAt: incident.statusChangedAt,
        resolvedAt: incident.resolvedAt,
    });

    logger.info({ incident: id, changedBy, to: Status.RESOLVED }, 'Breach incident resolved');
    return updated;
}
