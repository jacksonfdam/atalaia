/**
 * Refreshing the catalog reads every category file with a conditional GET,
 * keeps the previous rows when a file is unchanged, empty or unreadable, and
 * records why a catalog feed address will not be fetched.
 */
import { jest, test, expect, describe, beforeEach } from '@jest/globals';
import { refreshDarkwebCatalog } from '#app/application/refreshDarkwebCatalog.js';
import { CATALOG_CATEGORIES } from '#app/infrastructure/darkweb/deepdarkCatalog.js';

const store = {
    upsertCategory: jest.fn(async () => ({ added: 1, updated: 0, removed: 0 })),
    recordCategoryState: jest.fn(async () => {}),
    categoryState: jest.fn(async () => [{ category: 'search_engines', state: 'ok', etag: 'old-etag' }]),
    listEntries: jest.fn(async () => [{ extra: { cve: 'CVE-2021-44228', poc: 'https://a', type: 'RCE' } }]),
};
const SEARCH = '|Name|Status|\n|-|-|\n|[Ahmia](http://ahmia.onion)|ONLINE|\n';
const RANSOM = '|Name|Status|User:Password|Tox ID or other channel|RSS Feed|\n|-|-|-|-|-|\n|[Feed](https://feed.example)|ONLINE|||https://feed.example/rss|\n|[Leak](http://leak.onion)|ONLINE|||http://leak.onion/rss|\n';

function fetchFileFor(map) {
    return jest.fn(async (file, { etag }) => {
        const answer = map[file];
        if (answer instanceof Error) throw answer;
        if (answer === 304) return { status: 304, etag };
        if (answer === undefined) return { status: 200, etag: null, body: '' };
        return { status: 200, etag: `etag-${file}`, body: answer };
    });
}

beforeEach(() => jest.clearAllMocks());

describe('refreshDarkwebCatalog', () => {
    test('reads every category file once, sending the stored ETag', async () => {
        const fetchFile = fetchFileFor({});
        await refreshDarkwebCatalog({ fetchFile, store, guard: async () => ({ ok: true }) });
        expect(fetchFile).toHaveBeenCalledTimes(CATALOG_CATEGORIES.length);
        expect(fetchFile).toHaveBeenCalledWith('search_engines.md', { etag: 'old-etag' });
    });

    test('an unchanged file keeps its rows and is ok', async () => {
        const result = await refreshDarkwebCatalog({ fetchFile: fetchFileFor({ 'search_engines.md': 304 }), store, guard: async () => ({ ok: true }) });
        expect(store.upsertCategory).not.toHaveBeenCalledWith('search_engines', expect.anything(), expect.anything());
        expect(store.recordCategoryState).toHaveBeenCalledWith('search_engines', { state: 'ok', etag: 'old-etag' });
        expect(result.categories.find(c => c.category === 'search_engines').state).toBe('ok');
    });

    test('a parsed file replaces the category rows', async () => {
        await refreshDarkwebCatalog({ fetchFile: fetchFileFor({ 'search_engines.md': SEARCH }), store, guard: async () => ({ ok: true }) });
        expect(store.upsertCategory).toHaveBeenCalledWith('search_engines', [expect.objectContaining({ name: 'Ahmia' })], expect.any(Object));
        expect(store.recordCategoryState).toHaveBeenCalledWith('search_engines', { state: 'ok', etag: 'etag-search_engines.md' });
    });

    test('a file that parses to nothing is EMPTY and keeps the previous rows', async () => {
        await refreshDarkwebCatalog({ fetchFile: fetchFileFor({ 'search_engines.md': '<html>oops</html>' }), store, guard: async () => ({ ok: true }) });
        expect(store.upsertCategory).not.toHaveBeenCalledWith('search_engines', expect.anything(), expect.anything());
        expect(store.recordCategoryState).toHaveBeenCalledWith('search_engines', { state: 'EMPTY', error: 'parsed no rows' });
    });

    test('a file that cannot be read is failed, and the others still refresh', async () => {
        const fetchFile = fetchFileFor({ 'search_engines.md': new Error('HTTP 503'), 'ransomware_gang.md': RANSOM });
        await refreshDarkwebCatalog({ fetchFile, store, guard: async () => ({ ok: true }) });
        expect(store.recordCategoryState).toHaveBeenCalledWith('search_engines', { state: 'failed', error: 'HTTP 503' });
        expect(store.upsertCategory).toHaveBeenCalledWith('ransomware_gang', expect.any(Array), expect.any(Object));
    });

    test('a clearweb feed the guard refuses is stored with the reason; onion feeds are not checked', async () => {
        const guard = jest.fn(async () => ({ ok: false, reason: 'resolves to a private or internal address' }));
        await refreshDarkwebCatalog({ fetchFile: fetchFileFor({ 'ransomware_gang.md': RANSOM }), store, guard });
        expect(guard).toHaveBeenCalledTimes(1);
        expect(guard).toHaveBeenCalledWith('https://feed.example/rss');
        const rows = store.upsertCategory.mock.calls.find(c => c[0] === 'ransomware_gang')[1];
        expect(rows.find(r => r.name === 'Feed').guardRejection).toBe('resolves to a private or internal address');
        expect(rows.find(r => r.name === 'Leak').guardRejection).toBeNull();
    });

    test('applies the stored exploited-CVE rows to tracked vulnerabilities, even when the file was unchanged', async () => {
        const applyRefs = jest.fn(async () => ({ updated: 1 }));
        const result = await refreshDarkwebCatalog({ fetchFile: fetchFileFor({ 'cve_most_exploited.md': 304 }), store, guard: async () => ({ ok: true }), applyRefs });
        expect(store.listEntries).toHaveBeenCalledWith({ category: 'cve_most_exploited' });
        expect(applyRefs).toHaveBeenCalledWith([expect.objectContaining({ extra: expect.objectContaining({ cve: 'CVE-2021-44228' }) })]);
        expect(result.exploitRefs).toEqual({ updated: 1 });
    });
});

