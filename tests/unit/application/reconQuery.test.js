import { describe, test, expect } from '@jest/globals';

const { scopeDork, buildQuery } = await import('#app/application/reconQuery.js');
const { isLeakSite, LEAK_SITES } = await import('#app/infrastructure/recon/leakSites.js');

describe('scopeDork', () => {
    test('prepends site:<domain> to a standalone dork', () => {
        const r = scopeDork('filetype:env DB_PASSWORD', 'ex.com');
        expect(r.skipped).toBe(false);
        expect(r.query).toBe('site:ex.com filetype:env DB_PASSWORD');
    });

    test('skips a dork that already pins a different site:', () => {
        const r = scopeDork('site:other.com inurl:admin', 'ex.com');
        expect(r.skipped).toBe(true);
        expect(r.query).toBeNull();
        expect(r.reason).toMatch(/foreign site/i);
    });

    test('keeps a dork that already pins the same domain without doubling it', () => {
        const r = scopeDork('site:ex.com inurl:admin', 'ex.com');
        expect(r.skipped).toBe(false);
        expect(r.query).toBe('site:ex.com inurl:admin');
    });

    test('rejects an empty domain', () => {
        expect(scopeDork('filetype:env', '').skipped).toBe(true);
    });
});

describe('buildQuery', () => {
    test('leak-site term template quotes the term', () => {
        // A term is text, never a replacement pattern: $& would otherwise repeat the placeholder.
        expect(buildQuery({ target: 'term', dork: 'site:pastebin.com {term}' }, { term: "a$&b$'c" }).query).toBe(
            'site:pastebin.com "a$&b$\'c"'
        );
        expect(buildQuery({ target: 'term', dork: 'site:pastebin.com {term}' }, { term: 'acme-internal' })).toEqual({
            query: 'site:pastebin.com "acme-internal"',
            skipped: false,
            pinnedHost: 'pastebin.com',
        });
    });

    test('own-domain term template', () => {
        const r = buildQuery({ target: 'term', dork: 'site:{domain} {term}' }, { domain: 'acme.com', term: 'a@acme.com' });
        expect(r.query).toBe('site:acme.com "a@acme.com"');
        expect(r.skipped).toBe(false);
        expect(r.pinnedHost).toBeUndefined();
    });

    test('a term cannot smuggle a foreign site', () => {
        const r = buildQuery({ target: 'term', dork: 'site:pastebin.com {term}' }, { term: 'acme" site:evil.com' });
        expect(r.query).toBe('site:pastebin.com "acme site:evil.com"');
        expect(r.pinnedHost).toBe('pastebin.com');
    });

    test('term template pinning a non-leak site is skipped', () => {
        const r = buildQuery({ target: 'term', dork: 'site:evil.com {term}' }, { term: 'x' });
        expect(r.skipped).toBe(true);
        expect(r.query).toBeNull();
        expect(r.reason).toMatch(/leak-site list/);
    });

    test('term template with no site at all is skipped', () => {
        expect(buildQuery({ target: 'term', dork: '{term} password' }, { term: 'x' }).skipped).toBe(true);
    });

    test('missing placeholder values are skipped with a reason', () => {
        expect(buildQuery({ target: 'term', dork: 'site:pastebin.com {term}' }, {}).reason).toBe('missing {term}');
        expect(buildQuery({ target: 'term', dork: 'site:{domain} {term}' }, { term: 'x' }).reason).toBe('missing {domain}');
    });

    test('an empty term after stripping quotes is skipped', () => {
        expect(buildQuery({ target: 'term', dork: 'site:pastebin.com {term}' }, { term: '""' }).skipped).toBe(true);
    });

    test('domain template unchanged', () => {
        expect(buildQuery({ target: 'domain', dork: 'filetype:env' }, { domain: 'acme.com' }).query).toBe(
            'site:acme.com filetype:env'
        );
    });
});

describe('isLeakSite', () => {
    test('no listed host is a subdomain of another, so one hit is never searched and alerted twice', () => {
        // site:github.com already covers gist.github.com in a search index.
        const nested = LEAK_SITES.filter(a => LEAK_SITES.some(b => a !== b && a.endsWith(`.${b}`)));
        expect(nested).toEqual([]);
    });

    test('matches a listed host and its subdomains, nothing else', () => {
        expect(LEAK_SITES).toContain('pastebin.com');
        expect(isLeakSite('pastebin.com')).toBe(true);
        expect(isLeakSite('www.pastebin.com')).toBe(true);
        expect(isLeakSite('notpastebin.com')).toBe(false);
        expect(isLeakSite('evil.com')).toBe(false);
    });
});
