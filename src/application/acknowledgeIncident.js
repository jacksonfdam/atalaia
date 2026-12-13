import { Status } from '../domain/enums/Status.js';
import { getIncident, updateIncidentStatus } from '../infrastructure/breach/incidentStore.js';
import logger from '../infrastructure/logger.js';

/**
 * Acknowledge a breach incident (OPEN → ACKNOWLEDGED). The entity validates the
 * transition and throws on an invalid one; the store writes the result — the
 * same split as acknowledgeVuln.
 *
 * @param {number|string} id
 * @param {string} changedBy  e.g. 'api:admin', 'slack:U12345'
 * @returns {Promise<object>} the updated incident
 */
export async function acknowledgeIncident(id, changedBy) {
    const incident = await getIncident(id);
    if (!incident) throw new Error(`Incident ${id} not found`);

    incident.updateStatus(Status.ACKNOWLEDGED, changedBy);

    const updated = await updateIncidentStatus(id, {
        status: incident.status,
        statusChangedBy: incident.statusChangedBy,
        statusChangedAt: incident.statusChangedAt,
        resolvedAt: incident.resolvedAt,
    });

    logger.info({ incident: id, changedBy, to: Status.ACKNOWLEDGED }, 'Breach incident acknowledged');
    return updated;
}
