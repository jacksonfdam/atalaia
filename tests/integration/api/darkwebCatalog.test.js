/**
 * The dark-web catalog API: listed under the Breach Monitor flag, filterable by
 * category, with the per-category refresh state, and a detached refresh.
 */
import { jest } from '@jest/globals';

jest.unstable_mockModule('axios', () => ({ default: { post: jest.fn(), get: jest.fn() } }));

const { test, expect, beforeAll, afterAll, beforeEach } = await import('@jest/globals');
const request = (await import('supertest')).default;
const {
    describeWithDatabase: describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
    truncateAll,
} = await import('../../helpers/postgres.js');
const { listening, closeServer } = await import('../../helpers/server.js');

const { schema } = useSchema('darkweb_catalog_api');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const store = await import('#app/infrastructure/darkweb/catalogStore.js');

const KEY = { 'X-API-Key': 'test-api-key' };
const BASE = '/api/v1/darkweb/catalog';
let app;

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
    await cache.initializeDatabase();
    app = await listening(createApp(cache));
});
afterAll(async () => {
    if (!hasDatabase) return;
    await closeServer(app);
    await tearDownSchema(schema);
});
beforeEach(async () => {
    if (!hasDatabase) return;
    await truncateAll();
    process.env.BREACH_MONITOR_ENABLED = 'true';
    invalidateSettings();
});

const entry = (category, name) => ({ category, name, url: `http://${name}.onion`, host: `${name}.onion`, isOnion: true, status: 'ONLINE', rssUrl: null, extra: {} });

describe('dark-web catalog API', () => {
    test('is off with the Breach Monitor', async () => {
        delete process.env.BREACH_MONITOR_ENABLED;
        invalidateSettings();
        expect((await request(app).get(BASE).set(KEY)).status).toBe(403);
    });

    test('lists entries, filtered by category, with the source and licence', async () => {
        await store.upsertCategory('search_engines', [entry('search_engines', 'ahmia')], {});
        await store.upsertCategory('markets', [entry('markets', 'mkt')], {});
        const res = await request(app).get(`${BASE}?category=search_engines`).set(KEY);
        expect(res.status).toBe(200);
        expect(res.body.entries.map(e => e.name)).toEqual(['ahmia']);
        expect(res.body.source).toMatchObject({ url: 'https://github.com/fastfire/deepdarkCTI', license: 'GPL-3.0' });
        expect(res.body.categories.map(c => c.category)).toContain('ransomware_gang');
    });

    test('an unknown category is a 400', async () => {
        expect((await request(app).get(`${BASE}?category=nope`).set(KEY)).status).toBe(400);
    });

    test('reports each category state', async () => {
        await store.recordCategoryState('forum', { state: 'EMPTY', error: 'parsed no rows' });
        const res = await request(app).get(`${BASE}/state`).set(KEY);
        expect(res.body.states).toEqual([expect.objectContaining({ category: 'forum', state: 'EMPTY' })]);
    });

    test('refresh is detached: 202 then 409 while one is queued', async () => {
        expect((await request(app).post(`${BASE}/refresh`).set(KEY)).status).toBe(202);
        expect((await request(app).post(`${BASE}/refresh`).set(KEY)).status).toBe(409);
        expect((await request(app).get(`${BASE}/refresh`).set(KEY)).status).toBe(200);
    });
});
