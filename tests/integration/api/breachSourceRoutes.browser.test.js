/**
 * Browser (forum) breach sources are configured over the API like a vendor key:
 * write-only credentials, a recipe for the generic entry, an optional session —
 * never a secret back, and a 409 when the environment pins the credentials.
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

const { schema } = useSchema('breach_source_routes_browser');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';
process.env.BREACH_MONITOR_ENABLED = 'true';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');

const KEY = { 'X-API-Key': 'test-api-key' };
const BASE = '/api/v1/breach-monitor';
let app;

async function sourceStatus(name) {
    const res = await request(app).get(`${BASE}/sources`).set(KEY);
    return res.body.sources.find(s => s.name === name);
}

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
    await cache.initializeDatabase();
    invalidateSettings();
    app = await listening(createApp(cache));
});

afterAll(async () => {
    if (!hasDatabase) return;
    await closeServer(app);
    await tearDownSchema(schema);
});

beforeEach(async () => {
    if (!hasDatabase) return;
    delete process.env.BREACHFORUMS_FORUM_USER;
    delete process.env.BREACHFORUMS_FORUM_PASSWORD;
    await truncateAll();
});

describe('breach browser-source routes', () => {
    test('stores credentials, reports them masked, never returns the secret', async () => {
        const put = await request(app)
            .put(`${BASE}/sources/breachforums/credentials`)
            .set(KEY)
            .send({ username: 'agent-smith', password: 'sup3r-s3cret-pw' });
        expect(put.status).toBe(200);
        expect(JSON.stringify(put.body)).not.toContain('sup3r-s3cret-pw');

        const status = await sourceStatus('breachforums');
        expect(status.isBrowser).toBe(true);
        expect(status.hasCredentials).toBe(true);
        expect(JSON.stringify(status)).not.toContain('sup3r-s3cret-pw');
        expect(JSON.stringify(status)).not.toContain('agent-smith');
    });

    test('a non-browser source rejects credential writes', async () => {
        const res = await request(app)
            .put(`${BASE}/sources/spycloud/credentials`)
            .set(KEY)
            .send({ username: 'x', password: 'y' });
        expect(res.status).toBe(400);
    });

    test('env-pinned credentials refuse the write with 409', async () => {
        process.env.BREACHFORUMS_FORUM_USER = 'envuser';
        process.env.BREACHFORUMS_FORUM_PASSWORD = 'envpass';
        const res = await request(app)
            .put(`${BASE}/sources/breachforums/credentials`)
            .set(KEY)
            .send({ username: 'a', password: 'b' });
        expect(res.status).toBe(409);
    });

    test('recipe write validates completeness for the generic entry', async () => {
        const bad = await request(app)
            .put(`${BASE}/sources/playwright/recipe`)
            .set(KEY)
            .send({ recipe: { loginUrl: 'https://f/login' } });
        expect(bad.status).toBe(400);

        const good = await request(app)
            .put(`${BASE}/sources/playwright/recipe`)
            .set(KEY)
            .send({
                recipe: {
                    loginUrl: 'https://f/login',
                    usernameSelector: '#u',
                    passwordSelector: '#p',
                    submitSelector: '#go',
                    loggedInSelector: '#me',
                    searchUrlTemplate: 'https://f/s?q={asset}',
                    resultSelector: '.r',
                },
            });
        expect(good.status).toBe(200);
        expect((await sourceStatus('playwright')).hasRecipe).toBe(true);
    });

    test('session upload rejects unparseable JSON before storing a dead session', async () => {
        const bad = await request(app)
            .put(`${BASE}/sources/breachforums/session`)
            .set(KEY)
            .send({ storageState: 'not-json{' });
        expect(bad.status).toBe(400);

        const good = await request(app)
            .put(`${BASE}/sources/breachforums/session`)
            .set(KEY)
            .send({ storageState: '{"cookies":[],"origins":[]}' });
        expect(good.status).toBe(200);
        expect((await sourceStatus('breachforums')).hasSession).toBe(true);
    });
});
