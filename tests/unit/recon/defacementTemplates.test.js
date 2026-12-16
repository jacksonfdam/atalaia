/**
 * Defacement archives record a site after it was defaced. Three domain
 * templates look up the operator's own domain there: the archive host is
 * pinned, the domain fills `{domain}`, and the archive must be on the leak-site
 * allow-list for the query to be built at all.
 */
import { test, expect, describe } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { buildQuery, scopeDork } from '#app/application/reconQuery.js';
import { isLeakSite } from '#app/infrastructure/recon/leakSites.js';

const ARCHIVES = ['zone-h.org', 'mirror-h.org', 'zone-xsec.com'];
const seed = JSON.parse(readFileSync(new URL('../../../src/infrastructure/recon/catalogData/leakSites.json', import.meta.url)));
const defacement = seed.templates.filter(t => t.source === 'defacement');

describe('defacement templates', () => {
    test('one domain template per archive', () => {
        expect(defacement.map(t => t.externalId).sort()).toEqual([...ARCHIVES].sort());
        for (const t of defacement) expect(t).toMatchObject({ target: 'domain', dork: `site:${t.externalId} "{domain}"` });
    });

    test.each(ARCHIVES)('%s renders for an owned domain and is an allowed host', archive => {
        const template = defacement.find(t => t.externalId === archive);
        expect(buildQuery(template, { domain: 'Example.com' })).toEqual({ query: `site:${archive} "example.com"`, skipped: false, pinnedHost: archive });
        expect(isLeakSite(archive)).toBe(true);
    });

    test('a {domain} template pinning a host off the allow-list is skipped', () => {
        expect(scopeDork('site:evil.example "{domain}"', 'example.com')).toMatchObject({ query: null, skipped: true });
    });

    test('a template without {domain} still cannot pin a foreign site', () => {
        expect(scopeDork('site:zone-h.org defaced', 'example.com')).toMatchObject({ query: null, skipped: true });
    });
});
