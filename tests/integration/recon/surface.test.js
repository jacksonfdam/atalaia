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
const registry = await import('#app/infrastructure/recon/surfaceSourceRegistry.js');
const { sendSurfaceAlerts } = await import('#app/application/sendSurfaceAlerts.js');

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

describe('registration facts and the alerts they owe', () => {
    const item = (kind, value, source = 'rdap') => ({ kind, value, source, details: {} });
    const ns = value => item('nameserver', value);
    const reg = ['registrar', 'nameserver', 'status', 'expiry'];

    async function runKinds(assetId, items, kinds = reg) {
        const run = await runs.startRun('surface');
        const outcome = await surface.reconcileSurface({ assetId, runId: run.id, kinds, items });
        await runs.finishRun(run.id, { status: 'ok' });
        return { run, outcome };
    }
    const owed = (warnDays = 30, now = new Date('2026-12-20T00:00:00Z')) => surface.owedSurfaceAlerts({ warnDays, now });

    test('every new kind is accepted, and an old item survives', async () => {
        const assetId = await asset();
        await runWith(assetId, [sub('a.acme.com')]);
        await runKinds(assetId, [item('registrar', 'MarkMonitor'), ns('ns1.acme.com'), item('status', 'client transfer prohibited'), item('expiry', '2030-01-01')]);
        const kinds = (await surface.listSurface({ assetId })).map(i => i.kind).sort();
        expect(kinds).toEqual(['expiry', 'nameserver', 'registrar', 'status', 'subdomain']);
        expect(surfaceKinds()).toEqual(expect.arrayContaining(['registrar', 'nameserver', 'status', 'expiry']));
    });

    test('the first nameserver observation owes nothing', async () => {
        const assetId = await asset();
        await runKinds(assetId, [ns('ns1.acme.com'), ns('ns2.acme.com')]);
        expect((await owed()).nameservers).toEqual([]);
    });

    test('a later change owes one alert listing both sides, and clearing it empties the queue', async () => {
        const assetId = await asset();
        await runKinds(assetId, [ns('ns1.acme.com'), ns('ns2.acme.com')]);
        const second = await runKinds(assetId, [ns('ns1.acme.com'), ns('evil.example.net')]);

        const before = await owed();
        expect(before.nameservers).toHaveLength(1);
        expect(before.nameservers[0]).toMatchObject({ assetId, assetValue: 'acme.com', runId: second.run.id, added: ['evil.example.net'], removed: ['ns2.acme.com'] });
        // Not cleared yet: asking again (a restart between mark and send) returns the same alert.
        expect((await owed()).nameservers).toHaveLength(1);

        await surface.clearSurfaceAlerts({ changeIds: before.nameservers[0].changeIds });
        expect((await owed()).nameservers).toEqual([]);
    });

    test('an unchanged nameserver set owes nothing on the next run', async () => {
        const assetId = await asset();
        await runKinds(assetId, [ns('ns1.acme.com')]);
        await runKinds(assetId, [ns('ns1.acme.com')]);
        expect((await owed()).nameservers).toEqual([]);
    });

    test('an expiry inside the window is owed once, outside it is not, and a past one is owed', async () => {
        const assetId = await asset();
        await runKinds(assetId, [item('expiry', '2027-01-05')]);
        const soon = (await owed(30)).expiries;
        expect(soon).toHaveLength(1);
        expect(soon[0]).toMatchObject({ assetId, assetValue: 'acme.com', date: '2027-01-05', daysLeft: 16 });
        expect((await owed(10)).expiries).toEqual([]);

        await surface.clearSurfaceAlerts({ itemIds: [soon[0].itemId] });
        expect((await owed(30)).expiries).toEqual([]);

        await runKinds(assetId, [item('expiry', '2026-12-01')]);
        const past = (await owed(30)).expiries.find(e => e.date === '2026-12-01');
        expect(past.daysLeft).toBeLessThan(0);
    });

    test('a renewal is a new value and is owed again; a removed expiry never is', async () => {
        const assetId = await asset();
        await runKinds(assetId, [item('expiry', '2027-01-05')]);
        const first = (await owed(30)).expiries[0];
        await surface.clearSurfaceAlerts({ itemIds: [first.itemId] });

        await runKinds(assetId, [item('expiry', '2027-01-15')]);
        const renewed = (await owed(30)).expiries;
        expect(renewed.map(e => e.date)).toEqual(['2027-01-15']);

        await runKinds(assetId, []);
        expect((await owed(30)).expiries).toEqual([]);
    });

    test('end to end: a nameserver change is sent once, kept owed if it could not be sent, and never repeated', async () => {
        const assetId = await asset();
        await runKinds(assetId, [ns('ns1.acme.com')]);
        await runKinds(assetId, [ns('ns1.acme.com'), ns('rogue.example.net')]);
        process.env.RECON_REGISTRATION_ALERTS_ENABLED = 'true';
        invalidateSettings();
        try {
            const down = jest.fn(async () => [{ channel: 'slack', ok: false }]);
            expect(await sendSurfaceAlerts({ notifySurfaceAlert: down })).toEqual({ sent: 0, failed: 1 });
            expect((await owed()).nameservers).toHaveLength(1);

            const up = jest.fn(async () => [{ channel: 'slack', ok: true }]);
            expect(await sendSurfaceAlerts({ notifySurfaceAlert: up })).toEqual({ sent: 1, failed: 0 });
            expect(up).toHaveBeenCalledWith(expect.objectContaining({ type: 'nameservers', added: ['rogue.example.net'], removed: [] }));

            expect(await sendSurfaceAlerts({ notifySurfaceAlert: up })).toEqual({ sent: 0, failed: 0 });
            expect(up).toHaveBeenCalledTimes(1);
        } finally {
            delete process.env.RECON_REGISTRATION_ALERTS_ENABLED;
            invalidateSettings();
        }
    });

    test('an expiry RDAP did not confirm in this run is not owed (RDAP off, failing or redacting)', async () => {
        const assetId = await asset();
        const first = await runKinds(assetId, [item('expiry', '2027-01-05')]);
        // A later run in which RDAP said nothing: the item keeps its old last_seen_run_id.
        const later = await runs.startRun('surface');
        await runs.finishRun(later.id, { status: 'ok' });
        expect((await surface.owedSurfaceAlerts({ warnDays: 30, now: new Date('2026-12-20T00:00:00Z'), seenInRunId: later.id })).expiries).toEqual([]);
        expect((await surface.owedSurfaceAlerts({ warnDays: 30, now: new Date('2026-12-20T00:00:00Z'), seenInRunId: first.run.id })).expiries).toHaveLength(1);
    });

    test('with registration alerts off, owed nameserver changes are dropped, so they cannot fire later as if current', async () => {
        const assetId = await asset();
        await runKinds(assetId, [ns('ns1.acme.com')]);
        await runKinds(assetId, [ns('ns1.acme.com'), ns('rogue.example.net')]);
        process.env.RECON_REGISTRATION_ALERTS_ENABLED = 'false';
        invalidateSettings();
        try {
            const notify = jest.fn(async () => [{ channel: 'slack', ok: true }]);
            expect(await sendSurfaceAlerts({ notifySurfaceAlert: notify })).toEqual({ sent: 0, failed: 0 });
            expect(notify).not.toHaveBeenCalled();
        } finally {
            delete process.env.RECON_REGISTRATION_ALERTS_ENABLED;
            invalidateSettings();
        }
        expect((await owed()).nameservers).toEqual([]);
    });

    test('a non-owned or disabled asset owes nothing', async () => {
        const { rows: [row] } = await query(`INSERT INTO monitored_assets (kind, value, ownership) VALUES ('DOMAIN', 'partner.com', 'third_party') RETURNING id`);
        const assetId = Number(row.id);
        await runKinds(assetId, [item('expiry', '2027-01-05'), ns('ns1.partner.com')]);
        await runKinds(assetId, [item('expiry', '2027-01-05'), ns('ns9.partner.com')]);
        expect(await owed()).toEqual({ nameservers: [], expiries: [] });
    });

    test('a bad expiry value can never make the query throw', async () => {
        const assetId = await asset();
        await query(`INSERT INTO recon_surface_items (asset_id, kind, value, source) VALUES (@assetId, 'expiry', 'soon', 'rdap')`, { assetId });
        await query(`INSERT INTO recon_surface_items (asset_id, kind, value, source) VALUES (@assetId, 'expiry', '2026-13-45', 'rdap')`, { assetId });
        await expect(owed()).resolves.toEqual({ nameservers: [], expiries: [] });
    });
});

function surfaceKinds() {
    return registry.SURFACE_KINDS;
}

describe('registration on the surface API', () => {
    test('the new kinds are accepted as a filter and an unknown one is still refused', async () => {
        const assetId = await asset();
        await runWith(assetId, [{ kind: 'expiry', value: '2030-01-01', source: 'rdap', details: {} }, sub('a.acme.com')], ['expiry', 'subdomain']);
        const res = await request(app).get(`${BASE}/surface?assetId=${assetId}&kind=expiry`).set(KEY);
        expect(res.status).toBe(200);
        expect(res.body.items.map(i => `${i.kind}:${i.value}`)).toEqual(['expiry:2030-01-01']);
        expect((await request(app).get(`${BASE}/surface?kind=bogus`).set(KEY)).status).toBe(400);
    });

    test('the sources list carries Cert Spotter (key optional) and RDAP (no key), both off, with no key material', async () => {
        const list = await request(app).get(`${BASE}/surface/sources`).set(KEY);
        const byName = Object.fromEntries(list.body.sources.map(s => [s.name, s]));
        expect(byName.certspotter).toMatchObject({ keyOptional: true, requiresKey: false, enabled: false, unconfiguredReason: null });
        expect(byName.rdap).toMatchObject({ keyOptional: false, requiresKey: false, enabled: false });
        expect(byName.crtsh.keyOptional).toBe(false);
    });

    test('Cert Spotter accepts an optional key and never returns it; RDAP refuses one', async () => {
        const saved = await request(app).put(`${BASE}/surface/sources/certspotter`).set(KEY).send({ apiKey: 'cs-secret-key-7788' });
        expect(saved.status).toBe(200);
        expect(saved.body).toMatchObject({ hasKey: true, keyHint: expect.stringContaining('7788') });
        expect(JSON.stringify(saved.body)).not.toContain('cs-secret-key');
        const refused = await request(app).put(`${BASE}/surface/sources/rdap`).set(KEY).send({ apiKey: 'x' });
        expect(refused.status).toBe(400);
        expect(refused.body.error).toMatch(/takes no key/);
    });

    test('a run keeps the domains a source had no data for', async () => {
        const run = await runs.startRun('surface');
        const unavailable = [{ domain: 'www.acme.com', source: 'rdap', kind: 'expiry', reason: 'no record' }];
        await runs.finishRun(run.id, { status: 'ok', summary: { domains: 1, unavailable } });
        const res = await request(app).get(`${BASE}/runs?kind=surface`).set(KEY);
        expect(res.body.runs[0].summary.unavailable).toEqual(unavailable);
    });
});

describe('archived kinds', () => {
    test('are accepted by the check constraint, an old item survives, and neither kind is ever removed by a reconcile that leaves them out', async () => {
        const assetId = await asset();
        await runWith(assetId, [sub('a.acme.com')]);
        await runWith(assetId, [
            { kind: 'archived_host', value: 'old.acme.com', source: 'wayback', details: { firstCaptured: '2019-01-01' } },
            { kind: 'archived_url', value: 'https://acme.com/.env', source: 'wayback', details: {} },
        ], ['subdomain']);
        await runWith(assetId, [sub('a.acme.com')], ['subdomain']);
        const kinds = (await surface.listSurface({ assetId })).map(i => i.kind).sort();
        expect(kinds).toEqual(['archived_host', 'archived_url', 'subdomain']);
        expect(registry.SURFACE_KINDS).toEqual(expect.arrayContaining(['archived_host', 'archived_url']));
    });
});

describe('wayback on the surface API', () => {
    test('the archived kinds are accepted as a filter', async () => {
        const assetId = await asset();
        await runWith(assetId, [
            { kind: 'archived_host', value: 'old.acme.com', source: 'wayback', details: { firstCaptured: '2019-01-01' } },
            sub('a.acme.com'),
        ], ['subdomain']);
        const res = await request(app).get(`${BASE}/surface?assetId=${assetId}&kind=archived_host`).set(KEY);
        expect(res.status).toBe(200);
        expect(res.body.items.map(i => `${i.kind}:${i.value}`)).toEqual(['archived_host:old.acme.com']);
    });

    test('the sources list carries wayback: off, no key, accumulating kinds', async () => {
        const list = await request(app).get(`${BASE}/surface/sources`).set(KEY);
        const wayback = list.body.sources.find(s => s.name === 'wayback');
        expect(wayback).toMatchObject({ enabled: false, requiresKey: false, keyOptional: false, kinds: ['archived_host', 'archived_url'] });
        expect((await request(app).put(`${BASE}/surface/sources/wayback`).set(KEY).send({ apiKey: 'x' })).status).toBe(400);
    });

    test('a run keeps the archived count and what was truncated', async () => {
        const run = await runs.startRun('surface');
        const truncated = [{ domain: 'acme.com', source: 'wayback', what: 'urls' }];
        await runs.finishRun(run.id, { status: 'ok', summary: { archivedAdded: 12, truncated } });
        const res = await request(app).get(`${BASE}/runs?kind=surface`).set(KEY);
        expect(res.body.runs[0].summary).toMatchObject({ archivedAdded: 12, truncated });
    });
});

describe('the archive and the live surface (final review)', () => {
    const archivedHost = value => ({ kind: 'archived_host', value, source: 'wayback', details: { firstCaptured: '2019-01-01' } });

    test('with changed=true, an archived host that is a current subdomain says so, whatever the filter hid', async () => {
        const assetId = await asset();
        await runWith(assetId, [sub('www.acme.com')]);
        await runWith(assetId, [archivedHost('www.acme.com'), archivedHost('old.acme.com')], []);
        const res = await request(app).get(`${BASE}/surface?assetId=${assetId}&changed=true`).set(KEY);
        const hosts = Object.fromEntries(res.body.items.filter(i => i.kind === 'archived_host').map(i => [i.value, i.alsoLive]));
        expect(hosts).toEqual({ 'www.acme.com': true, 'old.acme.com': false });
        expect(res.body.items.some(i => i.kind === 'subdomain')).toBe(false);
    });

    test('a large archived batch on one domain does not hide another domain\'s removed rows', async () => {
        const a = await asset();
        await runWith(a, [sub('gone.acme.com')]);
        const { rows: [other] } = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', 'other.com') RETURNING id`);
        const b = Number(other.id);
        const run = await runs.startRun('surface');
        await surface.reconcileSurface({ assetId: a, runId: run.id, kinds: ['subdomain'], items: [] });
        const many = Array.from({ length: 1100 }, (_, i) => archivedHost(`h${i}.other.com`));
        await surface.reconcileSurface({ assetId: b, runId: run.id, kinds: [], items: many });
        await runs.finishRun(run.id, { status: 'ok' });
        const res = await request(app).get(`${BASE}/surface`).set(KEY);
        expect(res.body.removed.map(r => r.value)).toContain('gone.acme.com');
    });

    test('the change history leaves archived kinds out by default and returns them on request', async () => {
        const assetId = await asset();
        await runWith(assetId, [sub('a.acme.com'), archivedHost('old.acme.com')], ['subdomain']);
        const plain = await request(app).get(`${BASE}/surface/changes?assetId=${assetId}`).set(KEY);
        expect(plain.body.changes.map(c => c.kind)).toEqual(['subdomain']);
        const all = await request(app).get(`${BASE}/surface/changes?assetId=${assetId}&archived=true`).set(KEY);
        expect(all.body.changes.map(c => c.kind).sort()).toEqual(['archived_host', 'subdomain']);
    });
});
