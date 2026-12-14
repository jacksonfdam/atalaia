/**
 * Scope a catalog dork to one domain.
 *
 * GHDB dorks are mostly standalone (`filetype:env DB_PASSWORD`), not
 * domain-parameterized, so scoping is applied here, never stored: the query is
 * `site:<domain> <dork>`. This is what keeps active mode inside the operator's
 * own domains — every outbound query is constrained to `domain` regardless of
 * what the raw dork contains.
 *
 * A dork that already pins a `site:` is a special case: if it pins the same
 * domain, it is kept verbatim (no doubling); if it pins a different host it
 * cannot be scoped to this asset and is skipped — in active mode that would
 * query a domain the operator does not own.
 */

const SITE_RE = /\bsite:([^\s]+)/i;

/**
 * @param {string} dork
 * @param {string} domain
 * @returns {{ query: string | null, skipped: boolean, reason?: string }}
 */
export function scopeDork(dork, domain) {
    const d = String(domain ?? '').trim().toLowerCase();
    if (!d) return { query: null, skipped: true, reason: 'no domain to scope to' };
    if (!dork) return { query: null, skipped: true, reason: 'empty dork' };

    const pinned = dork.match(SITE_RE);
    if (pinned) {
        const host = pinned[1].toLowerCase();
        if (host === d || host.endsWith(`.${d}`)) {
            return { query: dork, skipped: false };
        }
        return { query: null, skipped: true, reason: 'template pins a foreign site:' };
    }

    return { query: `site:${d} ${dork}`, skipped: false };
}
