/**
 * The attack surface: a run reconciles what the sources saw — new items added,
 * missing ones removed, a returning one added again — and the API serves the
 * surface, what the last run changed, and the history.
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

const { schema } = useSchema('recon_surface');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const { query, queryOne } = await import('#app/infrastructure/db/pool.js');
const runs = await import('#app/infrastructure/recon/reconRunStore.js');
const surface = await import('#app/infrastructure/recon/surfaceStore.js');

const KEY = { 'X-API-Key': 'test-api-key' };
const BASE = '/api/v1/recon-monitor';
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
    process.env.RECON_MONITOR_ENABLED = 'true';
    delete process.env.RECON_SURFACE_ENABLED;
    invalidateSettings();
});

async function asset() {
    const { rows: [row] } = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', 'acme.com') RETURNING id`);
    return Number(row.id);
}
const sub = value => ({ kind: 'subdomain', value, source: 'crtsh', details: {} });

async function runWith(assetId, items, kinds = ['subdomain']) {
    const run = await runs.startRun('surface');
    const outcome = await surface.reconcileSurface({ assetId, runId: run.id, kinds, items });
    await runs.finishRun(run.id, { status: 'ok' });
    return { run, outcome };
}

describe('surface reconciliation', () => {
    test('adds, removes and re-adds, and records each change', async () => {
        const assetId = await asset();
        const first = await runWith(assetId, [sub('a.acme.com'), sub('b.acme.com')]);
        expect(first.outcome.added.map(i => i.value)).toEqual(['a.acme.com', 'b.acme.com']);

        const second = await runWith(assetId, [sub('a.acme.com')]);
        expect(second.outcome.added).toEqual([]);
        expect(second.outcome.removed.map(i => i.value)).toEqual(['b.acme.com']);

        const third = await runWith(assetId, [sub('a.acme.com'), sub('b.acme.com')]);
        expect(third.outcome.added.map(i => i.value)).toEqual(['b.acme.com']);

        const history = await surface.listChanges({ assetId });
        expect(history.map(c => `${c.change}:${c.value}`).sort()).toEqual(
            ['added:a.acme.com', 'added:b.acme.com', 'added:b.acme.com', 'removed:b.acme.com']
        );
    });

    test('a kind left out of the run is never marked removed', async () => {
        const assetId = await asset();
        await runWith(assetId, [sub('a.acme.com')]);
        const run = await runs.startRun('surface');
        const outcome = await surface.reconcileSurface({ assetId, runId: run.id, kinds: ['certificate'], items: [] });
        expect(outcome.removed).toEqual([]);
        expect(await surface.listSurface({ assetId })).toHaveLength(1);
    });
});

describe('surface API', () => {
    test('marks what the last run added, and changed=true keeps only that plus what it removed', async () => {
        const assetId = await asset();
        await runWith(assetId, [sub('a.acme.com'), sub('old.acme.com')]);
        await runWith(assetId, [sub('a.acme.com'), sub('new.acme.com')]);

        const all = await request(app).get(`${BASE}/surface?assetId=${assetId}`).set(KEY);
        expect(all.status).toBe(200);
        expect(all.body.enabled).toBe(false);
        expect(all.body.items.map(i => [i.value, i.isNew])).toEqual([['a.acme.com', false], ['new.acme.com', true]]);

        const changed = await request(app).get(`${BASE}/surface?assetId=${assetId}&changed=true`).set(KEY);
        expect(changed.body.items.map(i => i.value)).toEqual(['new.acme.com']);
        expect(changed.body.removed.map(c => c.value)).toEqual(['old.acme.com']);

        const history = await request(app).get(`${BASE}/surface/changes?assetId=${assetId}`).set(KEY);
        expect(history.body.changes).toHaveLength(4);
    });

    test('lists the latest runs of a kind', async () => {
        const assetId = await asset();
        await runWith(assetId, [sub('a.acme.com')]);
        const res = await request(app).get(`${BASE}/runs?kind=surface`).set(KEY);
        expect(res.body.runs).toHaveLength(1);
        expect(res.body.runs[0]).toMatchObject({ kind: 'surface', status: 'ok' });
        expect((await request(app).get(`${BASE}/runs?kind=ports`).set(KEY)).status).toBe(400);
    });

    test('a collection cannot be queued while surface collection is off', async () => {
        const res = await request(app).post(`${BASE}/surface/scan`).set(KEY);
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/off/);
    });

    test('lists the sources and turns one off; a keyless source refuses a key', async () => {
        const list = await request(app).get(`${BASE}/surface/sources`).set(KEY);
        expect(list.body.sources.map(s => s.name)).toContain('crtsh');
        const off = await request(app).put(`${BASE}/surface/sources/crtsh`).set(KEY).send({ enabled: false });
        expect(off.body).toMatchObject({ name: 'crtsh', enabled: false });
        expect((await request(app).put(`${BASE}/surface/sources/crtsh`).set(KEY).send({ apiKey: 'x' })).status).toBe(400);
        expect((await request(app).put(`${BASE}/surface/sources/nope`).set(KEY).send({ enabled: true })).status).toBe(404);
    });

    test('the passive port sources are off by default; Shodan stores its key encrypted and never returns it', async () => {
        const list = await request(app).get(`${BASE}/surface/sources`).set(KEY);
        const byName = Object.fromEntries(list.body.sources.map(s => [s.name, s]));
        expect(byName.internetdb).toMatchObject({ enabled: false, requiresKey: false });
        expect(byName.shodan).toMatchObject({ enabled: false, requiresKey: true });

        const saved = await request(app).put(`${BASE}/surface/sources/shodan`).set(KEY).send({ apiKey: 'shodan-secret-1234', enabled: true });
        expect(saved.status).toBe(200);
        expect(JSON.stringify(saved.body)).not.toContain('shodan-secret');
        const row = await queryOne(`SELECT api_key_cipher FROM search_provider_config WHERE name = 'shodan'`);
        expect(row.api_key_cipher).not.toContain('shodan-secret');
    });

    test('is behind the recon flag', async () => {
        process.env.RECON_MONITOR_ENABLED = 'false';
        invalidateSettings();
        expect((await request(app).get(`${BASE}/surface`).set(KEY)).status).toBe(403);
    });
});
