/**
 * The catalog store keeps deepdarkCTI's rows in Postgres. A row that disappears
 * upstream is marked removed, never deleted; an empty parse never wipes a
 * category; and each category's refresh state is recorded.
 */
const { test, expect, beforeAll, afterAll, beforeEach } = await import('@jest/globals');
const {
    describeWithDatabase: describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
    truncateAll,
} = await import('../../helpers/postgres.js');

const { schema } = useSchema('darkweb_catalog_store');
const store = await import('#app/infrastructure/darkweb/catalogStore.js');

const entry = (name, over = {}) => ({
    category: 'search_engines', name, url: `http://${name.toLowerCase()}.onion`, host: `${name.toLowerCase()}.onion`,
    isOnion: true, status: 'ONLINE', rssUrl: null, extra: {}, ...over,
});

beforeAll(async () => { if (hasDatabase) await setUpSchema(schema); });
afterAll(async () => { if (hasDatabase) await tearDownSchema(schema); });
beforeEach(async () => { if (hasDatabase) await truncateAll(); });

describe('catalogStore', () => {
    test('upserts a category and lists it back', async () => {
        const result = await store.upsertCategory('search_engines', [entry('A'), entry('B')], { commit: 'c1', etag: 'e1' });
        expect(result).toEqual({ added: 2, updated: 0, removed: 0 });
        const rows = await store.listEntries({ category: 'search_engines' });
        expect(rows.map(r => r.name).sort()).toEqual(['A', 'B']);
        expect(rows[0]).toMatchObject({ category: 'search_engines', isOnion: true, status: 'ONLINE', removed: false });
    });

    test('a row gone upstream is marked removed, not deleted', async () => {
        await store.upsertCategory('search_engines', [entry('A'), entry('B'), entry('C')], {});
        const result = await store.upsertCategory('search_engines', [entry('A', { status: 'OFFLINE' }), entry('B')], {});
        expect(result).toEqual({ added: 0, updated: 2, removed: 1 });
        const all = await store.listEntries({ category: 'search_engines', includeRemoved: true });
        expect(all.find(r => r.name === 'C').removed).toBe(true);
        expect(all.find(r => r.name === 'A').status).toBe('OFFLINE');
        expect((await store.listEntries({ category: 'search_engines' })).map(r => r.name).sort()).toEqual(['A', 'B']);
    });

    test('a row that comes back is no longer removed', async () => {
        await store.upsertCategory('search_engines', [entry('A'), entry('B')], {});
        await store.upsertCategory('search_engines', [entry('A')], {});
        await store.upsertCategory('search_engines', [entry('A'), entry('B')], {});
        expect((await store.listEntries({ category: 'search_engines' })).map(r => r.name).sort()).toEqual(['A', 'B']);
    });

    test('filters by status and by onion', async () => {
        await store.upsertCategory('ransomware_gang', [
            entry('On', { category: 'ransomware_gang' }),
            entry('Off', { category: 'ransomware_gang', status: 'OFFLINE' }),
            entry('Web', { category: 'ransomware_gang', isOnion: false, url: 'https://web.example', host: 'web.example' }),
        ], {});
        expect((await store.listEntries({ category: 'ransomware_gang', status: 'ONLINE', onion: true })).map(r => r.name)).toEqual(['On']);
    });

    test('records each category state, and a guard rejection per entry', async () => {
        await store.upsertCategory('ransomware_gang', [entry('Feed', { category: 'ransomware_gang', isOnion: false, url: 'https://f.example', host: 'f.example', guardRejection: 'resolves to a private or internal address' })], { etag: 'abc' });
        await store.recordCategoryState('ransomware_gang', { state: 'ok', etag: 'abc' });
        await store.recordCategoryState('forum', { state: 'EMPTY', error: 'parsed no rows' });
        const states = await store.categoryState();
        expect(states.find(s => s.category === 'ransomware_gang')).toMatchObject({ state: 'ok', etag: 'abc' });
        expect(states.find(s => s.category === 'forum')).toMatchObject({ state: 'EMPTY', error: 'parsed no rows' });
        const [row] = await store.listEntries({ category: 'ransomware_gang' });
        expect(row.guardRejection).toMatch(/private/);
    });

    test('labels hosts by category', async () => {
        await store.upsertCategory('markets', [entry('Mkt', { category: 'markets', host: 'mkt.onion', url: 'http://mkt.onion' })], {});
        expect(await store.hostLabels(['mkt.onion', 'other.onion'])).toEqual({ 'mkt.onion': 'markets' });
    });

    test('the scan cursor stamps and loads units per kind', async () => {
        await store.stampUnits('search', ['a', 'b']);
        await store.stampUnits('leaksite', ['x']);
        const cursor = await store.loadCursor('search');
        expect([...cursor.keys()].sort()).toEqual(['a', 'b']);
        expect(cursor.get('a')).toBeInstanceOf(Date);
    });
});
