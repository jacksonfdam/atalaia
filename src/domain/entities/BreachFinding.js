import { normalizeSeverity } from '../enums/Severity.js';

/**
 * One match of a monitored asset against a piece of collected content.
 *
 * `verdict` follows the matcher's discipline, like an advisory match:
 *   - 'match'      — a justified hit (exact token, or a bounded fuzzy match)
 *   - 'unverified' — kept with a `reason`, never claimed as a clean hit
 * A no-match is never a finding: the matcher simply does not emit one.
 *
 * The raw matched text can contain a plaintext credential, so it never lives on
 * the entity. The store encrypts it at rest; the entity carries only
 * `evidenceHint`, a masked form safe to render and to send in an alert.
 */
class BreachFinding {
    constructor({
        id = null,
        assetId = null,
        assetKind = null,
        assetValue = null,
        sourceName,
        sourceRef = null,
        matchKind = 'exact',
        verdict = 'match',
        reason = null,
        evidenceHint = null,
        severity = 'UNKNOWN',
        observedAt = null,
        createdAt = null,
    }) {
        this.id = id;
        this.assetId = assetId;
        this.assetKind = assetKind;
        this.assetValue = assetValue;
        this.sourceName = sourceName;
        this.sourceRef = sourceRef;
        this.matchKind = matchKind;
        this.verdict = verdict;
        this.reason = reason;
        this.evidenceHint = evidenceHint;
        this.severity = normalizeSeverity(severity);
        this.observedAt = observedAt;
        this.createdAt = createdAt;
    }

    isVerified() {
        return this.verdict === 'match';
    }
}

export default BreachFinding;
