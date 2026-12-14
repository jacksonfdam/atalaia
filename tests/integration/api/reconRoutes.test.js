/**
 * Integration tests for the passive Recon Monitor API: the feature-flag gate,
 * importing the catalog, listing/filtering dorks, and generating a per-domain
 * recon checklist of scoped search URLs.
 */
import { jest } from '@jest/globals';

const post = jest.fn();
jest.unstable_mockModule('axios', () => ({ default: { post, get: jest.fn() } }));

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

const { schema } = useSchema('recon_routes');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { initializeDatabase } = cache;
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');

const ENV_KEYS = ['RECON_MONITOR_ENABLED'];
for (const key of ENV_KEYS) delete process.env[key];

const KEY = { 'X-API-Key': 'test-api-key' };
const BASE = '/api/v1/recon-monitor';
let app;

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
    await initializeDatabase();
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
    for (const key of ENV_KEYS) delete process.env[key];
    invalidateSettings();
});

describe('Recon Monitor passive API', () => {
    test('refuses when the feature is disabled', async () => {
        process.env.RECON_MONITOR_ENABLED = 'false';
        invalidateSettings();
        const res = await request(app).get(`${BASE}/catalog`).set(KEY);
        expect(res.status).toBe(403);
        delete process.env.RECON_MONITOR_ENABLED;
    });

    test('refresh imports the catalog and list returns the templates', async () => {
        const refresh = await request(app).post(`${BASE}/catalog/refresh`).set(KEY);
        expect(refresh.status).toBe(200);
        expect(refresh.body.imported).toBeGreaterThan(0);

        const list = await request(app).get(`${BASE}/catalog`).set(KEY);
        expect(list.status).toBe(200);
        expect(list.body.templates.length).toBe(refresh.body.imported);
    });

    test('filters the catalog by category', async () => {
        await request(app).post(`${BASE}/catalog/refresh`).set(KEY);
        const res = await request(app).get(`${BASE}/catalog?category=LOGIN_PORTALS`).set(KEY);
        expect(res.status).toBe(200);
        expect(res.body.templates.length).toBeGreaterThan(0);
        expect(res.body.templates.every(t => t.category === 'LOGIN_PORTALS')).toBe(true);
    });

    test('generates a scoped checklist for a domain', async () => {
        await request(app).post(`${BASE}/catalog/refresh`).set(KEY);
        const res = await request(app).get(`${BASE}/checklist?domain=example.com`).set(KEY);
        expect(res.status).toBe(200);
        const flat = res.body.groups.flatMap(g => g.items);
        const runnable = flat.find(i => !i.skipped);
        expect(runnable.query.startsWith('site:example.com ')).toBe(true);
        expect(runnable.url).toContain('google.com/search');
    });

    test('400s a checklist with no domain', async () => {
        const res = await request(app).get(`${BASE}/checklist`).set(KEY);
        expect(res.status).toBe(400);
    });
});
