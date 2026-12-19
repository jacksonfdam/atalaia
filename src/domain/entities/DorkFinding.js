import { normalizeSeverity } from '../enums/Severity.js';
import { Status, isValidStatus } from '../enums/Status.js';
import { normalizeDorkCategory, DorkCategory } from '../enums/DorkCategory.js';

/**
 * One hit: a search result that a dork surfaced for a monitored domain.
 *
 * `verdict` follows the same discipline as a breach match:
 *   - 'match'      — a confident hit (a faithful provider ran the dork intact)
 *   - 'unverified' — kept with a `reason` (a low-fidelity provider ran the dork
 *                    degraded), never counted as a confirmed exposure
 * A no-match is never a finding: the evaluator simply does not emit one.
 *
 * A result snippet can carry a plaintext credential, so the raw snippet is never
 * a field on the entity. The store encrypts it at rest; the entity carries only
 * `evidenceHint`, a masked form safe to render and to send in an alert.
 *
 * The OPEN → ACKNOWLEDGED → RESOLVED lifecycle lives directly on the finding: a
 * dork hit is a single actionable URL, so there is no separate incident.
 */
class DorkFinding {
    constructor({
        id = null,
        assetId = null,
        assetValue = null,
        templateId = null,
        category = null,
        provider = null,
        url = null,
        title = null,
        evidenceHint = null,
        verdict = 'match',
        reason = null,
        severity = 'UNKNOWN',
        status = Status.OPEN,
        firstObservedAt = null,
        observedAt = null,
        assessment = null,
        notifiedAt = null,
        notifiedChannels = null,
        remediation = null,
        createdAt = null,
    }) {
        this.id = id;
        this.assetId = assetId;
        this.assetValue = assetValue;
        this.templateId = templateId;
        this.category = category ? (normalizeDorkCategory(category) ?? DorkCategory.OTHER) : null;
        this.provider = provider;
        this.url = url;
        this.title = title;
        this.evidenceHint = evidenceHint;
        this.verdict = verdict;
        this.reason = reason;
        this.severity = normalizeSeverity(severity);
        // No normalizeStatus export exists; uppercase then guard, defaulting to
        // OPEN, the way Incident normalizes its own status.
        const upperStatus = typeof status === 'string' ? status.trim().toUpperCase() : status;
        this.status = isValidStatus(upperStatus) ? upperStatus : Status.OPEN;
        this.firstObservedAt = firstObservedAt;
        this.observedAt = observedAt;
        // The model's opinion, beside the rule severity — never in place of it.
        this.assessment = assessment ?? null;
        this.notifiedAt = notifiedAt ?? null;
        // [{ channel, ok }] per configured channel; null when unknown (sent before it was recorded).
        this.notifiedChannels = Array.isArray(notifiedChannels) ? notifiedChannels : null;
        // From the template that found it, read at query time, never stored here.
        this.remediation = remediation ?? null;
        this.createdAt = createdAt;
    }

    isVerified() {
        return this.verdict === 'match';
    }
}

export default DorkFinding;
