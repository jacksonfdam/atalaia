/**
 * The onion search engines Atalaia can query: Robin's sixteen templates,
 * cross-checked against what the catalog says is online.
 */
import { test, expect, describe } from '@jest/globals';
import { ONION_ENGINES, activeEngines, engineQueryUrl } from '#app/infrastructure/darkweb/onionSearchEngines.js';

const torgle = ONION_ENGINES.find(e => e.name === 'Torgle');

describe('ONION_ENGINES', () => {
    test('sixteen engines, each an onion host with a {query} template on that host', () => {
        expect(ONION_ENGINES).toHaveLength(16);
        for (const e of ONION_ENGINES) {
            expect(e.host).toMatch(/^[a-z2-7]{56}\.onion$/);
            expect(new URL(e.queryTemplate.replace('{query}', 'x')).hostname).toBe(e.host);
        }
    });

    test('a query is encoded so it cannot add parameters of its own', () => {
        const url = engineQueryUrl(torgle, 'acme corp&x=1+2');
        expect(new URL(url).searchParams.get('query')).toBe('acme corp&x=1+2');
    });
});

describe('activeEngines', () => {
    test('an engine the catalog marks OFFLINE is skipped', () => {
        const { queryable, skipped } = activeEngines([{ name: 'Torgle', host: torgle.host, status: 'OFFLINE' }]);
        expect(skipped).toEqual([{ name: 'Torgle', reason: 'offline' }]);
        expect(queryable.map(e => e.name)).not.toContain('Torgle');
        expect(queryable).toHaveLength(15);
    });

    test('a catalog engine Atalaia has no template for is known but not queryable', () => {
        const { knownNotQueryable } = activeEngines([{ name: 'Haystak', host: 'haystak5njsmn2hqkewecpaxetahtwhsbsa64jom2k22z5afxhnpxfid.onion', status: 'ONLINE' }]);
        expect(knownNotQueryable).toEqual([{ name: 'Haystak', host: 'haystak5njsmn2hqkewecpaxetahtwhsbsa64jom2k22z5afxhnpxfid.onion' }]);
    });

    test('with no catalog every engine is queryable', () => {
        expect(activeEngines([]).queryable).toHaveLength(16);
    });
});
