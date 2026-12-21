/**
 * What the Certificate Transparency sources agree on, so two of them can never
 * disagree about what counts as a subdomain of an owned domain.
 */

export const MAX_SUBDOMAINS = 1000;
export const MAX_CERTIFICATES = 200;
export const NAMES_KEPT = 20;
export const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** A certificate name, lower-cased, a wildcard reduced to the name it covers. */
export function normaliseName(name) {
    return String(name).trim().toLowerCase().replace(/^\*\./, '');
}

/** True for a well-formed hostname strictly below `apex` (already lower-cased). */
export function isSubdomainOf(apex, name) {
    return name !== apex && name.endsWith(`.${apex}`) && HOSTNAME.test(name);
}
