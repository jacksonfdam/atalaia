import { Status, isValidStatus, isValidTransition } from '../enums/Status.js';
import { Severity, normalizeSeverity } from '../enums/Severity.js';

/**
 * A deduplicated breach exposure an operator acts on. Repeat sightings of the
 * same leak fold into one incident by `fingerprint`; the status lifecycle is
 * the vulnerability lifecycle (OPEN → ACKNOWLEDGED → RESOLVED), reused rather
 * than re-invented so there is one transition table in the codebase.
 *
 * `evidence` is a redacted summary (counts, asset, source) — never a secret.
 */
class Incident {
    constructor({
        id = null,
        fingerprint,
        title,
        severity = Severity.UNKNOWN,
        status = Status.OPEN,
        assetId = null,
        sourceName = null,
        recordCount = 1,
        evidence = {},
        firstSeenAt = null,
        lastSeenAt = null,
        statusChangedBy = null,
        statusChangedAt = null,
        resolvedAt = null,
        resolution = null,
        assessment = null,
        notifiedAt = null,
        notifiedChannels = null,
        createdAt = null,
        updatedAt = null,
    }) {
        this.id = id;
        this.fingerprint = fingerprint;
        this.title = title;
        this.severity = normalizeSeverity(severity);
        this.status = isValidStatus(status) ? status : Status.OPEN;
        this.assetId = assetId;
        this.sourceName = sourceName;
        this.recordCount = Number(recordCount) || 0;
        // jsonb comes back parsed; guard against a legacy string or null.
        this.evidence = evidence && typeof evidence === 'object' ? evidence : {};
        this.firstSeenAt = firstSeenAt;
        this.lastSeenAt = lastSeenAt;
        this.statusChangedBy = statusChangedBy;
        this.statusChangedAt = statusChangedAt;
        this.resolvedAt = resolvedAt;
        // 'fixed' or 'dismissed' once resolved; see IncidentResolution.
        this.resolution = resolution ?? null;
        // The model's opinion, beside the rule severity — never in place of it.
        this.assessment = assessment ?? null;
        this.notifiedAt = notifiedAt ?? null;
        // [{ channel, ok }] per configured channel; null when unknown (sent before it was recorded).
        this.notifiedChannels = Array.isArray(notifiedChannels) ? notifiedChannels : null;
        this.createdAt = createdAt;
        this.updatedAt = updatedAt;
    }

    isCritical() {
        return this.severity === Severity.CRITICAL;
    }

    isOpen() {
        return this.status === Status.OPEN;
    }

    /**
     * Transition to a new status with audit info, mirroring Vulnerability.
     * Resolving stamps resolvedAt so a report can tell when exposure was closed.
     *
     * @param {string} newStatus - Target status from Status enum
     * @param {string} changedBy - Who triggered it (e.g. 'api:admin', 'slack:U123')
     * @param {string} [changedAt] - ISO timestamp, defaults to now
     * @throws {Error} If the transition is invalid
     */
    updateStatus(newStatus, changedBy, changedAt) {
        if (!isValidStatus(newStatus)) {
            throw new Error(`Invalid status: ${newStatus}`);
        }

        if (!isValidTransition(this.status, newStatus)) {
            throw new Error(`Invalid transition: ${this.status} → ${newStatus}`);
        }

        const at = changedAt || new Date().toISOString();
        this.status = newStatus;
        this.statusChangedBy = changedBy;
        this.statusChangedAt = at;
        if (newStatus === Status.RESOLVED) this.resolvedAt = at;
    }
}

export default Incident;
