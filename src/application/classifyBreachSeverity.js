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
 * A ransomware listing (`signal: 'ransomware_listing'`) is not a mention: it is
 * a group publicly claiming an attack. It is CRITICAL when the listed domain is
 * the operator's own, HIGH for a third party's domain or a keyword.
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
 * @param {string|null} [signal.signal]  What kind of sighting, e.g. 'ransomware_listing'
 * @param {'owned'|'third_party'} [signal.ownership]  Whose domain the asset is
 * @returns {string} a Severity value
 */
export function classifyBreachSeverity({
    secret = null,
    assetKind = null,
    sourceTier = 'standard',
    recordCount = 1,
    signal = null,
    ownership = 'owned',
} = {}) {
    if (secret === 'plaintext') return Severity.CRITICAL;
    if (secret === 'hash') return Severity.HIGH;

    if (signal === 'ransomware_listing') {
        return assetKind === 'DOMAIN' && ownership !== 'third_party' ? Severity.CRITICAL : Severity.HIGH;
    }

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
