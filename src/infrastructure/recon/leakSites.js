/**
 * The one list of hosts a `term` dork template may pin with `site:`.
 *
 * Term templates search a search engine's index of these sites for the
 * operator's own opted-in keywords, emails and usernames — paste sites, code
 * hosts, public boards and shared documents, where leaked material usually
 * surfaces. Nothing is fetched from these sites; the query goes to a sanctioned
 * search provider. A term template that pins any other host is skipped, so the
 * scanner can never be aimed at an arbitrary site.
 *
 * Extend this list and the leak-site seed together (a test keeps them in step).
 */
export const LEAK_SITES = Object.freeze([
    'pastebin.com',
    'ghostbin.com',
    'paste.ee',
    'rentry.co',
    'github.com',
    'gitlab.com',
    'trello.com',
    'docs.google.com',
    'drive.google.com',
    's3.amazonaws.com',
    'notion.site',
]);

/**
 * Archives of defaced websites. Domain templates may pin these, with the
 * operator's own domain in `{domain}`: a hit is the domain's own defacement
 * record. Kept apart from LEAK_SITES because no term template searches them.
 */
export const DEFACEMENT_ARCHIVES = Object.freeze(['zone-h.org', 'mirror-h.org', 'zone-xsec.com']);

const PINNABLE = Object.freeze([...LEAK_SITES, ...DEFACEMENT_ARCHIVES]);

/**
 * Whether a host is a listed leak site or defacement archive, or a subdomain
 * of one — the hosts a template may pin besides the operator's own domain.
 * @param {string} host
 * @returns {boolean}
 */
export function isLeakSite(host) {
    const h = String(host ?? '').trim().toLowerCase();
    if (!h) return false;
    return PINNABLE.some(site => h === site || h.endsWith(`.${site}`));
}
