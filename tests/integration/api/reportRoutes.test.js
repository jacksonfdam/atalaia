/**
 * GET /reports/weekly carries how the report goes out: the cron the worker
 * registers it with and which channels are ready, report or not.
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

const { schema } = useSchema('report_routes');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { createApp } = await import('#app/interface/http/createApp.js');
const KEY = { 'X-API-Key': 'test-api-key' };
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
    delete process.env.WEEKLY_REPORT_CRON;
});

describe('GET /api/v1/reports/weekly delivery', () => {
    test('states the default schedule and no ready channel on a fresh install', async () => {
        const res = await request(app).get('/api/v1/reports/weekly').set(KEY);
        expect(res.status).toBe(200);
        expect(res.body.delivery).toEqual({ cron: '0 9 * * 1', email: false, telegram: false, subscribedRepositories: 0 });
    });

    test('states the operator’s schedule when WEEKLY_REPORT_CRON is set', async () => {
        process.env.WEEKLY_REPORT_CRON = '0 8 * * 5';
        const res = await request(app).get('/api/v1/reports/weekly').set(KEY);
        expect(res.body.delivery.cron).toBe('0 8 * * 5');
    });
});
