/**
 * The dark-web search source: each watched asset is searched on the onion
 * engines, a bounded number of (asset × engine) queries per run, rotating so
 * every pair is reached. A result matches on its title alone: no result page
 * is ever fetched in monitoring.
 */
import { jest, test, expect, describe, beforeEach } from '@jest/globals';

const torConfigured = jest.fn(() => true);
const torFetchHtml = jest.fn();
jest.unstable_mockModule('#app/infrastructure/tor/torHttp.js', () => ({ torConfigured, torFetchHtml }));

const cursor = new Map();
const store = {
    listEntries: jest.fn(async () => []),
    loadCursor: jest.fn(async () => new Map(cursor)),
    stampUnits: jest.fn(async (_kind, keys) => { for (const k of keys) cursor.set(k, new Date(Date.now() + cursor.size)); }),
    hostLabels: jest.fn(async () => ({})),
};
jest.unstable_mockModule('#app/infrastructure/darkweb/catalogStore.js', () => store);

const source = await import('#app/infrastructure/breach/sources/darkwebSearch.js');
const { ONION_ENGINES } = await import('#app/infrastructure/darkweb/onionSearchEngines.js');
const { evaluateExposure } = await import('#app/application/breachExposure.js');

const DOMAIN = { id: 1, kind: 'DOMAIN', value: 'acme.com', ownership: 'third_party' };
const KEYWORD = { id: 2, kind: 'KEYWORD', value: 'acmecorp', reconEnabled: true };
const OPTED_OUT = { id: 3, kind: 'KEYWORD', value: 'secretproject', reconEnabled: false };
const HIT = 'http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion/thread/9';

beforeEach(() => {
    cursor.clear();
    jest.clearAllMocks();
    torConfigured.mockReturnValue(true);
    delete process.env.DARKWEB_SEARCH_MAX_QUERIES;
});

describe('darkwebSearch', () => {
    test('a result whose title names the asset is an item; one that does not is dropped, and no result page is fetched', async () => {
        const search = jest.fn(async () => ({
            results: [
                { url: HIT, title: 'acme.com employee dump for sale', engine: 'Torgle', hostLabel: 'forum' },
                { url: 'http://bbcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion/', title: 'Unrelated market', engine: 'Torgle', hostLabel: null },
            ],
            engines: [],
        }));
        const items = await source.fetch([DOMAIN], { search });
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
            ref: HIT,
            text: `acme.com employee dump for sale\n${HIT}`,
            incidentKey: 'darkweb:abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion',
            incidentTitle: 'Mention of acme.com on abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion',
        });
        expect(items[0].reason).toMatch(/forum/);
        expect(torFetchHtml).not.toHaveBeenCalledWith(HIT, expect.anything());
    });

    test('only DOMAIN assets and opted-in term assets are ever searched', async () => {
        const search = jest.fn(async () => ({ results: [], engines: [] }));
        await source.fetch([DOMAIN, KEYWORD, OPTED_OUT], { search });
        const terms = search.mock.calls.map(c => c[0]);
        expect(new Set(terms)).toEqual(new Set(['acme.com', 'acmecorp']));
    });

    test('queries are bounded per run and rotate until every unit has run', async () => {
        process.env.DARKWEB_SEARCH_MAX_QUERIES = '20';
        const engines = ONION_ENGINES.slice(0, 15);
        store.listEntries.mockResolvedValue(ONION_ENGINES.slice(15).map(e => ({ name: e.name, host: e.host, status: 'OFFLINE' })));
        const seen = new Set();
        const search = jest.fn(async (term, { engines: used }) => {
            for (const e of used) seen.add(`${term}:${e.host}`);
            return { results: [], engines: [] };
        });
        await source.fetch([DOMAIN, KEYWORD], { search });
        const first = search.mock.calls.reduce((n, c) => n + c[1].engines.length, 0);
        expect(first).toBe(20);
        await source.fetch([DOMAIN, KEYWORD], { search });
        expect(seen.size).toBe(2 * engines.length);
    });

    test('without Tor it is unconfigured and sends nothing anywhere', async () => {
        torConfigured.mockReturnValue(false);
        const search = jest.fn();
        expect(await source.unconfiguredReason()).toMatch(/TOR_SOCKS_URL/);
        expect(await source.fetch([KEYWORD], { search })).toEqual([]);
        expect(search).not.toHaveBeenCalled();
    });

    test('a hit named only in the onion address survives the exposure check', async () => {
        const url = 'http://cbcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion/leaks/acme.com';
        const search = jest.fn(async () => ({ results: [{ url, title: 'New leaks posted', engine: 'Torgle', hostLabel: null }], engines: [] }));
        const items = await source.fetch([DOMAIN], { search });
        expect(items).toHaveLength(1);
        const proto = evaluateExposure([DOMAIN], items, { sourceName: 'darkwebsearch', sourceTier: 'open' });
        expect(proto.findings ?? proto).not.toHaveLength(0);
    });

    test('an asset whose search failed is not marked as searched, and all failing is an error', async () => {
        const search = jest.fn(async () => { throw new Error('every engine refused'); });
        await expect(source.fetch([DOMAIN], { search })).rejects.toThrow(/every engine refused|could be searched/);
        expect(store.stampUnits).not.toHaveBeenCalled();
    });

    test('stops at its time budget and leaves the rest for the next run', async () => {
        let clock = 0;
        const now = () => clock;
        const search = jest.fn(async () => { clock += 600; return { results: [], engines: [] }; });
        await source.fetch([DOMAIN, KEYWORD], { search, now, budgetMs: 500 });
        expect(search).toHaveBeenCalledTimes(1);
        expect(store.stampUnits).toHaveBeenCalledTimes(1);
    });

    test('a search that throws does not stop the other assets', async () => {
        const search = jest.fn()
            .mockRejectedValueOnce(new Error('boom'))
            .mockResolvedValue({ results: [{ url: HIT, title: 'acmecorp', engine: 'X', hostLabel: null }], engines: [] });
        const items = await source.fetch([DOMAIN, KEYWORD], { search });
        expect(items).toHaveLength(1);
    });
});
