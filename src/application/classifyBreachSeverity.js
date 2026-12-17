import { Severity } from '../domain/enums/Severity.js';

/**
 * How bad is a breach match? Pure, so it can be reasoned about and tested on its
 * own, mirroring the advisory matcher's separation of judgement from I/O.
 *
 * The base reading is the kind of data exposed:
 *   - a plaintext credential  → CRITICAL (immediately usable)
 *   - a hashed credential      → HIGH     (crackable, not instant)
 *   - an email/domain/username mention, no secret → MEDIUM
 *   - a keyword-only mention, or a breach at a vendor you use → LOW
 *
 * Then two nudges, applied only upward: a premium/vendor source or a large
 * record count raises a mention a step, because breadth and provenance both
 * make exposure more actionable. Secrets are already at the top and do not move.
 */

const BULK_THRESHOLD = 1000;

/**
 * @param {object} signal
 * @param {'plaintext'|'hash'|null} [signal.secret]  What the matcher found next to the asset
 * @param {string} [signal.assetKind]
 * @param {'premium'|'standard'} [signal.sourceTier]  Vendor feed vs public paste/manual
 * @param {number} [signal.recordCount]
 * @returns {string} a Severity value
 */
export function classifyBreachSeverity({ secret = null, assetKind = null, sourceTier = 'standard', recordCount = 1 } = {}) {
    if (secret === 'plaintext') return Severity.CRITICAL;
    if (secret === 'hash') return Severity.HIGH;

    // No secret: a mention. Keywords are the weakest signal.
    // A vendor breach is not a leak of your own data, so a technology reads like a keyword.
    let base = assetKind === 'KEYWORD' || assetKind === 'TECHNOLOGY' ? Severity.LOW : Severity.MEDIUM;

    const bumped = sourceTier === 'premium' || Number(recordCount) >= BULK_THRESHOLD;
    if (bumped) {
        if (base === Severity.LOW) base = Severity.MEDIUM;
        else if (base === Severity.MEDIUM) base = Severity.HIGH;
    }

    return base;
}
