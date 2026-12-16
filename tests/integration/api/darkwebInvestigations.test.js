/**
 * The investigations API: hidden (404) unless investigations are enabled,
 * detached runs (202 and a queued job), soft delete, and follow-up questions
 * answered from the saved report only.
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

const { schema } = useSchema('darkweb_investigations_api');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const { queueState } = await import('#app/infrastructure/queue/boss.js');
const { QUEUES } = await import('#app/infrastructure/queue/jobs.js');
const store = await import('#app/infrastructure/darkweb/investigationStore.js');

const KEY = { 'X-API-Key': 'test-api-key' };
const BASE = '/api/v1/darkweb/investigations';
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
    process.env.DARKWEB_INVESTIGATIONS_ENABLED = 'true';
    invalidateSettings();
});

describe('dark-web investigations API', () => {
    test('is not there at all while investigations are off', async () => {
        delete process.env.DARKWEB_INVESTIGATIONS_ENABLED;
        invalidateSettings();
        expect((await request(app).get(BASE).set(KEY)).status).toBe(404);
        expect((await request(app).post(BASE).set(KEY).send({ query: 'acme', preset: 'threat_intel' })).status).toBe(404);
    });

    test('a valid request is accepted, stored queued and put on the queue', async () => {
        const res = await request(app).post(BASE).set(KEY).send({ query: '  acme corp leak ', preset: 'corporate', customInstructions: 'HR data' });
        expect(res.status).toBe(202);
        expect(res.body.id).toEqual(expect.any(Number));
        const row = await store.get(res.body.id);
        expect(row).toMatchObject({ query: 'acme corp leak', preset: 'corporate', custom_instructions: 'HR data', status: 'queued' });
        const state = await queueState(QUEUES.DARKWEB_INVESTIGATE);
        expect(state.running || state.queued || state.state).toBeTruthy();
    });

    test('an empty query or an unknown preset is a 400', async () => {
        expect((await request(app).post(BASE).set(KEY).send({ query: '  ', preset: 'threat_intel' })).status).toBe(400);
        expect((await request(app).post(BASE).set(KEY).send({ query: 'acme', preset: 'astrology' })).status).toBe(400);
        expect((await request(app).post(BASE).set(KEY).send({ query: 'x'.repeat(501), preset: 'threat_intel' })).status).toBe(400);
    });

    test('lists, shows, and soft-deletes', async () => {
        const { id } = await store.create({ query: 'acme', preset: 'threat_intel' });
        expect((await request(app).get(BASE).set(KEY)).body.investigations.map(i => i.id)).toEqual([id]);
        expect((await request(app).get(`${BASE}/${id}`).set(KEY)).body.investigation).toMatchObject({ id, query: 'acme' });
        expect((await request(app).delete(`${BASE}/${id}`).set(KEY)).status).toBe(204);
        expect((await request(app).get(`${BASE}/${id}`).set(KEY)).status).toBe(404);
        expect((await request(app).delete(`${BASE}/${id}`).set(KEY)).status).toBe(404);
    });

    test('a follow-up on a deleted investigation is a 404', async () => {
        const { id } = await store.create({ query: 'acme', preset: 'threat_intel' });
        await store.softDelete(id);
        expect((await request(app).post(`${BASE}/${id}/followup`).set(KEY).send({ question: 'who?' })).status).toBe(404);
    });

    test('a follow-up needs a finished report, a question, and a model', async () => {
        const { id } = await store.create({ query: 'acme', preset: 'threat_intel' });
        expect((await request(app).post(`${BASE}/${id}/followup`).set(KEY).send({ question: 'who?' })).status).toBe(409);
        await store.update(id, { status: 'ok', report_md: '## Key Insights\n- a seller' });
        expect((await request(app).post(`${BASE}/${id}/followup`).set(KEY).send({ question: ' ' })).status).toBe(400);
        const noModel = await request(app).post(`${BASE}/${id}/followup`).set(KEY).send({ question: 'who?' });
        expect(noModel.status).toBe(409);
        expect(noModel.body.error).toMatch(/model/i);
    });

    test('lists the presets', async () => {
        const res = await request(app).get('/api/v1/darkweb/presets').set(KEY);
        expect(res.body.presets.map(p => p.id)).toEqual(['threat_intel', 'ransomware', 'identity', 'corporate']);
    });
});
