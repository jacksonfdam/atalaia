/**
 * How a resolved breach incident was closed. Not a status: an incident is
 * RESOLVED either way, and the resolution only says whether the exposure was
 * dealt with or dismissed as not worth acting on.
 */
export const IncidentResolution = Object.freeze({
    FIXED: 'fixed',
    DISMISSED: 'dismissed',
});

/** @param {string} resolution @returns {boolean} */
export function isValidResolution(resolution) {
    return Object.values(IncidentResolution).includes(resolution);
}
