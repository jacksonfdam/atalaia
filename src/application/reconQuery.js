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

import { isLeakSite } from '../infrastructure/recon/leakSites.js';

const SITE_RE = /\bsite:([^\s]+)/i;
const SITE_RE_ALL = /\bsite:([^\s]+)/gi;

/**
 * @param {string} dork
 * @param {string} domain
 * @returns {{ query: string | null, skipped: boolean, reason?: string }}
 */
export function scopeDork(dork, domain) {
    const d = String(domain ?? '').trim().toLowerCase();
    if (!d) return { query: null, skipped: true, reason: 'no domain to scope to' };
    if (!dork) return { query: null, skipped: true, reason: 'empty dork' };

    // A domain template with a {domain} placeholder looks the domain up on a
    // pinned archive (`site:zone-h.org "{domain}"`): every pinned host must be
    // the domain itself or a listed host, never anywhere else.
    if (dork.includes('{domain}')) {
        const filled = dork.replaceAll('{domain}', () => d);
        const hosts = [...filled.matchAll(SITE_RE_ALL)].map(m => m[1].toLowerCase());
        if (hosts.length === 0) return { query: null, skipped: true, reason: '{domain} template pins no site:' };
        let pinnedHost;
        for (const host of hosts) {
            if (host === d || host.endsWith(`.${d}`)) continue;
            if (!isLeakSite(host)) return { query: null, skipped: true, reason: 'template pins a site outside the allow-list' };
            pinnedHost = host;
        }
        return pinnedHost ? { query: filled, skipped: false, pinnedHost } : { query: filled, skipped: false };
    }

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

/**
 * Build the outbound query for a template and one work unit.
 *
 * `domain` templates are scoped by `scopeDork`, unchanged. `term` templates carry
 * placeholders: `{term}` becomes the operator's term as one quoted phrase (any
 * `"` stripped, so a term can never close the phrase and add operators of its
 * own), and `{domain}` becomes the monitored domain. The `site:` check runs on
 * the template with only `{domain}` filled in — never on the term — so a term
 * containing `site:` stays inert text inside its quotes. Every pinned host must be
 * the unit's own domain or a listed leak site; a term template with no `site:`
 * at all would search the open web, which the spec rules out, so it is skipped.
 *
 * @param {{ dork: string, target?: string }} template
 * @param {{ domain?: string, term?: string }} unit
 * @returns {{ query: string|null, skipped: boolean, reason?: string, pinnedHost?: string }}
 */
/**
 * The phrase a term is searched as: quotes removed (the query adds its own), so
 * a term cannot close the phrase and add operators. The result check reads the
 * same phrase.
 * @param {string} term
 * @returns {string}
 */
export function termPhrase(term) {
    return String(term ?? '').replace(/"/g, '').trim();
}

export function buildQuery(template, { domain, term } = {}) {
    if (template?.target !== 'term') return scopeDork(template?.dork, domain);

    const dork = String(template.dork ?? '');
    const d = String(domain ?? '').trim().toLowerCase();
    const needsDomain = dork.includes('{domain}');

    if (!dork.includes('{term}')) return skip('term template has no {term}');
    const phrase = termPhrase(term);
    if (!phrase) return skip('missing {term}');
    if (needsDomain && !d) return skip('missing {domain}');

    const scoped = needsDomain ? dork.replaceAll('{domain}', () => d) : dork;
    const hosts = [...scoped.matchAll(SITE_RE_ALL)].map(m => m[1].toLowerCase());
    if (hosts.length === 0) return skip('term template pins no site:');

    let pinnedHost;
    for (const host of hosts) {
        if (needsDomain && host === d) continue;
        if (!isLeakSite(host)) return skip('term template pins a site outside the leak-site list');
        pinnedHost = host;
    }

    const query = scoped.replaceAll('{term}', () => `"${phrase}"`);
    return pinnedHost ? { query, skipped: false, pinnedHost } : { query, skipped: false };
}

function skip(reason) {
    return { query: null, skipped: true, reason };
}
