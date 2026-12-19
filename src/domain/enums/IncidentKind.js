/**
 * What a breach incident is about, read from its fingerprint.
 *
 * The fingerprint is `<assetId>:<incidentKey>` when a source supplies its own
 * key (`darkweb:<host>`, `ransomware:<group>`) and `<assetId>:<source>`
 * otherwise, so the second segment names the kind for the two dark-web sources
 * and anything else is an ordinary leak. There is no kind column: the
 * fingerprint is already the key that folds repeat sightings together, and a
 * second copy of it could disagree.
 */
export const IncidentKind = Object.freeze({
    DARKWEB: 'darkweb',
    RANSOMWARE: 'ransomware',
    OTHER: 'other',
});

/** @param {string} kind @returns {boolean} */
export function isValidIncidentKind(kind) {
    return Object.values(IncidentKind).includes(kind);
}

/**
 * @param {string|null|undefined} fingerprint
 * @returns {string} one of IncidentKind
 */
export function incidentKindOf(fingerprint) {
    const segment = String(fingerprint ?? '').split(':')[1];
    return segment === IncidentKind.DARKWEB || segment === IncidentKind.RANSOMWARE ? segment : IncidentKind.OTHER;
}
