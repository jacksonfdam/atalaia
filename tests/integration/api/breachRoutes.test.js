/**
 * Integration tests for the Breach Monitor API.
 *
 * Nothing leaves the process: axios is stubbed, so an incident's channel alerts
 * are exercised without a network. What is under test is the feature flag gate,
 * the asset lifecycle, that a manual import of a credential dump raises a
 * CRITICAL incident without the plaintext secret ever appearing in a response,
 * the acknowledge/resolve transitions, and the env-pin guard on a vendor key.
 */
import { jest } from '@jest/globals';

const post = jest.fn();
jest.unstable_mockModule('axios', () => ({ default: { post, get: jest.fn() } }));
const enqueueAssessment = jest.fn(async () => ({ accepted: true, jobId: 'j' }));
jest.unstable_mockModule('#app/application/assessAndNotify.js', () => ({ enqueueAssessment, assessAndNotify: jest.fn() }));
const assessmentAvailable = jest.fn(async () => true);
jest.unstable_mockModule('#app/application/assessFinding.js', () => ({ assessmentAvailable, generateAssessment: jest.fn() }));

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

const { schema } = useSchema('breach_routes');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { initializeDatabase } = cache;
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');

const ENV_KEYS = ['BREACH_MONITOR_ENABLED', 'SPYCLOUD_API_KEY'];
for (const key of ENV_KEYS) delete process.env[key];

const KEY = { 'X-API-Key': 'test-api-key' };
const BASE = '/api/v1/breach-monitor';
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
    process.env.BREACH_MONITOR_ENABLED = 'true';
    invalidateSettings();
    post.mockReset();
});

describe('Breach Monitor API', () => {
    test('refuses every route when the feature flag is off', async () => {
        delete process.env.BREACH_MONITOR_ENABLED;
        invalidateSettings();

        const res = await request(app).get(`${BASE}/assets`).set(KEY);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('feature_disabled');
    });

    test('creates, lists and soft-deletes a monitored asset', async () => {
        const created = await request(app)
            .post(`${BASE}/assets`)
            .set(KEY)
            .send({ kind: 'email', value: 'CEO@acme.com', label: 'CEO' });
        expect(created.status).toBe(201);
        expect(created.body.kind).toBe('EMAIL');
        expect(created.body.value).toBe('ceo@acme.com'); // normalised

        const listed = await request(app).get(`${BASE}/assets`).set(KEY);
        expect(listed.body.assets).toHaveLength(1);

        const removed = await request(app).delete(`${BASE}/assets/${created.body.id}`).set(KEY);
        expect(removed.status).toBe(204);

        const afterDelete = await request(app).get(`${BASE}/assets`).set(KEY);
        expect(afterDelete.body.assets).toHaveLength(0);
    });

    test('bulk import adds a list, auto-detecting kinds and skipping duplicates', async () => {
        await request(app).post(`${BASE}/assets`).set(KEY).send({ kind: 'domain', value: 'acme.com' });

        const res = await request(app)
            .post(`${BASE}/assets/bulk`)
            .set(KEY)
            .send({ text: 'acme.com\nceo@acme.com\n*@acme.com\n10.0.0.1\nACME.com' });

        expect(res.status).toBe(201);
        expect(res.body.total).toBe(4); // ACME.com collapsed with acme.com
        expect(res.body.created.map(a => a.kind)).toEqual(['EMAIL', 'EMAIL_PATTERN', 'IP_ADDRESS']);
        expect(res.body.duplicates).toEqual(['acme.com']); // already monitored
        expect(res.body.failed).toEqual([]);

        const listed = await request(app).get(`${BASE}/assets`).set(KEY);
        expect(listed.body.assets).toHaveLength(4);
    });

    test('bulk import with an explicit kind applies it to every value', async () => {
        const res = await request(app)
            .post(`${BASE}/assets/bulk`)
            .set(KEY)
            .send({ text: 'alice, bob', kind: 'username' });

        expect(res.status).toBe(201);
        expect(res.body.created.map(a => a.kind)).toEqual(['USERNAME', 'USERNAME']);
        expect(res.body.created.map(a => a.value)).toEqual(['alice', 'bob']);
    });

    test('bulk import validates empty text and an unknown kind', async () => {
        const empty = await request(app).post(`${BASE}/assets/bulk`).set(KEY).send({ text: '  \n , ' });
        expect(empty.status).toBe(400);

        const noText = await request(app).post(`${BASE}/assets/bulk`).set(KEY).send({});
        expect(noText.status).toBe(400);

        const badKind = await request(app)
            .post(`${BASE}/assets/bulk`)
            .set(KEY)
            .send({ text: 'acme.com', kind: 'nope' });
        expect(badKind.status).toBe(400);
    });

    test('a manual import of a credential dump raises a CRITICAL incident with no plaintext secret', async () => {
        await request(app).post(`${BASE}/assets`).set(KEY).send({ kind: 'email', value: 'you@acme.com' });

        const imported = await request(app)
            .post(`${BASE}/import`)
            .set(KEY)
            .send({ sourceUrl: 'https://paste.example/x', content: 'you@acme.com:hunter2\nunrelated line' });

        expect(imported.status).toBe(201);
        expect(imported.body.findings).toHaveLength(1);
        expect(imported.body.incidents).toHaveLength(1);
        expect(imported.body.incidents[0].severity).toBe('CRITICAL');

        // The plaintext credential must not appear anywhere in the response.
        expect(JSON.stringify(imported.body)).not.toContain('hunter2');

        const incidents = await request(app).get(`${BASE}/incidents`).set(KEY);
        expect(incidents.body.incidents).toHaveLength(1);
        expect(JSON.stringify(incidents.body)).not.toContain('hunter2');
    });

    test('acknowledge then resolve, and reject an invalid transition', async () => {
        await request(app).post(`${BASE}/assets`).set(KEY).send({ kind: 'domain', value: 'acme.com' });
        const imported = await request(app)
            .post(`${BASE}/import`)
            .set(KEY)
            .send({ content: 'leak mentioning acme.com here' });
        const id = imported.body.incidents[0].id;

        const ack = await request(app).post(`${BASE}/incidents/${id}/acknowledge`).set(KEY);
        expect(ack.status).toBe(200);
        expect(ack.body.status).toBe('ACKNOWLEDGED');

        const resolved = await request(app).post(`${BASE}/incidents/${id}/resolve`).set(KEY);
        expect(resolved.status).toBe(200);
        expect(resolved.body.status).toBe('RESOLVED');
        expect(resolved.body.resolvedAt).not.toBeNull();

        // RESOLVED is terminal: acknowledging again is a 409.
        const again = await request(app).post(`${BASE}/incidents/${id}/acknowledge`).set(KEY);
        expect(again.status).toBe(409);
    });

    test('an env-pinned vendor key cannot be set through the API', async () => {
        process.env.SPYCLOUD_API_KEY = 'pinned';
        const res = await request(app)
            .put(`${BASE}/sources/spycloud/config`)
            .set(KEY)
            .send({ apiKey: 'something' });
        expect(res.status).toBe(409);
        expect(res.body.locked).toBe(true);
    });

    test('lists sources with the manual source, the open sources, the four vendors, and the four browser forums', async () => {
        const res = await request(app).get(`${BASE}/sources`).set(KEY);
        expect(res.status).toBe(200);
        const names = res.body.sources.map(s => s.name);
        expect(names.sort()).toEqual(
            ['manual', 'pwnedpasswords', 'hibp', 'reddit', 'localdataset', 'disclosurefeed', 'spycloud', 'recordedfuture', 'flashpoint', 'intel471', 'darkforums', 'breachforums', 'xss', 'exploit', 'leakforum', 'darknetarmy', 'playwright', 'ransomwarelive', 'ransomlook', 'ransomwarefeeds', 'darkwebsearch', 'ransomwareleaksites'].sort()
        );
    });

    test('each source carries its last run outcome: failed with the reason, EMPTY, ok, or never run', async () => {
        const { recordRun } = await import('#app/infrastructure/breach/breachSourceState.js');
        await recordRun('darkwebsearch', { state: 'failed', items: 0, error: 'every onion engine was unreachable over Tor' });
        await recordRun('ransomwarefeeds', { state: 'EMPTY', items: 0, error: null });
        await recordRun('ransomlook', { state: 'ok', items: 3, error: null });

        const res = await request(app).get(`${BASE}/sources`).set(KEY);
        const byName = Object.fromEntries(res.body.sources.map(s => [s.name, s]));
        expect(byName.darkwebsearch.lastRun).toMatchObject({
            state: 'failed',
            items: 0,
            error: 'every onion engine was unreachable over Tor',
            ranAt: expect.any(String),
        });
        expect(byName.ransomwarefeeds.lastRun).toMatchObject({ state: 'EMPTY', items: 0, error: null });
        expect(byName.ransomlook.lastRun).toMatchObject({ state: 'ok', items: 3, error: null });
        expect(byName.hibp.lastRun).toBeNull();

        // A later run replaces the outcome rather than piling up beside it.
        await recordRun('darkwebsearch', { state: 'ok', items: 1, error: null });
        const again = await request(app).get(`${BASE}/sources`).set(KEY);
        expect(again.body.sources.find(s => s.name === 'darkwebsearch').lastRun).toMatchObject({ state: 'ok', error: null });
    });

    test('an unknown run state is refused by the database', async () => {
        const { recordRun } = await import('#app/infrastructure/breach/breachSourceState.js');
        await expect(recordRun('ransomlook', { state: 'healthy', items: 0, error: null })).rejects.toThrow();
    });

    test('without Tor the dark-web search says it needs Tor', async () => {
        delete process.env.TOR_SOCKS_URL;
        const res = await request(app).get(`${BASE}/sources`).set(KEY);
        const search = res.body.sources.find(s => s.name === 'darkwebsearch');
        expect(search).toMatchObject({ defaultEnabled: false, unconfiguredReason: expect.stringMatching(/TOR_SOCKS_URL/), statusNote: null });
        expect(res.body.sources.find(s => s.name === 'hibp').statusNote).toBeNull();
    });

    test('the Reddit source persists a subreddit list and validates it', async () => {
        const bad = await request(app).put(`${BASE}/sources/reddit/settings`).set(KEY).send({ subreddits: [] });
        expect(bad.status).toBe(400);

        const notArray = await request(app).put(`${BASE}/sources/reddit/settings`).set(KEY).send({ subreddits: 'netsec' });
        expect(notArray.status).toBe(400);

        const ok = await request(app)
            .put(`${BASE}/sources/reddit/settings`)
            .set(KEY)
            .send({ subreddits: [' netsec ', '', 'r/cybersecurity'] });
        expect(ok.status).toBe(200);
        expect(ok.body.settings.subreddits).toEqual(['netsec', 'r/cybersecurity']);

        const list = await request(app).get(`${BASE}/sources`).set(KEY);
        const reddit = list.body.sources.find(s => s.name === 'reddit');
        expect(reddit.subreddits).toEqual(['netsec', 'r/cybersecurity']);
        expect(reddit.unconfiguredReason).toBeNull();
    });

    test('settings on an unknown source is a 404', async () => {
        const res = await request(app).put(`${BASE}/sources/nope/settings`).set(KEY).send({ subreddits: ['netsec'] });
        expect(res.status).toBe(404);
    });

    test('scan is detached: 202 then 409 while one is queued', async () => {
        const first = await request(app).post(`${BASE}/scan`).set(KEY);
        expect(first.status).toBe(202);
        const second = await request(app).post(`${BASE}/scan`).set(KEY);
        expect(second.status).toBe(409);
    });
    test('a domain asset can be marked third-party, and ownership round-trips', async () => {
        const res = await request(app).post(`${BASE}/assets`).set(KEY)
            .send({ kind: 'DOMAIN', value: 'supplier.com', ownership: 'third_party' });
        expect(res.status).toBe(201);
        expect(res.body.ownership).toBe('third_party');

        const patched = await request(app).patch(`${BASE}/assets/${res.body.id}`).set(KEY).send({ ownership: 'owned' });
        expect(patched.status).toBe(200);
        expect(patched.body.ownership).toBe('owned');
    });

    test('ownership defaults to owned and an unknown value is a 400', async () => {
        const plain = await request(app).post(`${BASE}/assets`).set(KEY).send({ kind: 'DOMAIN', value: 'mine.com' });
        expect(plain.body.ownership).toBe('owned');

        const bad = await request(app).post(`${BASE}/assets`).set(KEY).send({ kind: 'DOMAIN', value: 'x.com', ownership: 'nope' });
        expect(bad.status).toBe(400);
    });

    test('third-party ownership is refused for a kind that is not a domain', async () => {
        const res = await request(app).post(`${BASE}/assets`).set(KEY)
            .send({ kind: 'EMAIL', value: 'a@b.com', ownership: 'third_party' });
        expect(res.status).toBe(400);
    });

    test('bulk import can mark every domain in the list third-party', async () => {
        const res = await request(app).post(`${BASE}/assets/bulk`).set(KEY)
            .send({ text: 'supplier.com\nops@supplier.com', ownership: 'third_party' });
        expect(res.status).toBe(201);
        const byKind = Object.fromEntries(res.body.created.map(a => [a.kind, a.ownership]));
        expect(byKind).toEqual({ DOMAIN: 'third_party', EMAIL: 'owned' });
    });

    test('a term asset can opt in to recon searches', async () => {
        const created = await request(app)
            .post(`${BASE}/assets`)
            .set(KEY)
            .send({ kind: 'email', value: 'a@acme.com', reconEnabled: true });
        expect(created.status).toBe(201);
        expect(created.body.reconEnabled).toBe(true);

        const off = await request(app).patch(`${BASE}/assets/${created.body.id}`).set(KEY).send({ reconEnabled: false });
        expect(off.status).toBe(200);
        expect(off.body.reconEnabled).toBe(false);
    });

    test('recon opt-in is refused for a kind that cannot be searched', async () => {
        const res = await request(app)
            .post(`${BASE}/assets`)
            .set(KEY)
            .send({ kind: 'hash', value: '5f4dcc3b5aa765d61d8327deb882cf99', reconEnabled: true });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('recon_not_applicable');

        const domain = await request(app).post(`${BASE}/assets`).set(KEY).send({ kind: 'domain', value: 'acme.com' });
        const patched = await request(app).patch(`${BASE}/assets/${domain.body.id}`).set(KEY).send({ reconEnabled: true });
        expect(patched.status).toBe(400);
        expect(patched.body.error).toBe('recon_not_applicable');
    });

    test('bulk import opts every term entry in, and leaves non-term kinds alone', async () => {
        const res = await request(app)
            .post(`${BASE}/assets/bulk`)
            .set(KEY)
            .send({ text: 'a@acme.com, b@acme.com, acme.com', reconEnabled: true });
        expect(res.status).toBe(201);
        const byValue = Object.fromEntries(res.body.created.map(a => [a.value, a.reconEnabled]));
        expect(byValue).toEqual({ 'a@acme.com': true, 'b@acme.com': true, 'acme.com': false });
    });

    test('reconTermAssets returns only opted-in, enabled, live term assets', async () => {
        const { reconTermAssets } = await import('#app/infrastructure/breach/monitoredAssetStore.js');
        const make = body => request(app).post(`${BASE}/assets`).set(KEY).send(body);
        await make({ kind: 'keyword', value: 'acme-internal', reconEnabled: true });
        await make({ kind: 'email', value: 'quiet@acme.com' });
        const disabled = await make({ kind: 'username', value: 'jdoe', reconEnabled: true });
        await request(app).patch(`${BASE}/assets/${disabled.body.id}`).set(KEY).send({ enabled: false });
        const gone = await make({ kind: 'email', value: 'gone@acme.com', reconEnabled: true });
        await request(app).delete(`${BASE}/assets/${gone.body.id}`).set(KEY);
        await make({ kind: 'domain', value: 'acme.com' });

        expect((await reconTermAssets()).map(a => a.value)).toEqual(['acme-internal']);
    });

    test('an incident carries its assessment, and regenerate queues a forced, silent job', async () => {
        const { upsertIncident, setAssessment } = await import('#app/infrastructure/breach/incidentStore.js');
        const { incident } = await upsertIncident({ fingerprint: 'fp-a', title: 't', severity: 'HIGH' });
        await setAssessment(incident.id, { summary: 's', risk: 'LOW' });

        const got = await request(app).get(`${BASE}/incidents/${incident.id}`).set(KEY);
        expect(got.body.assessment).toEqual({ summary: 's', risk: 'LOW' });

        enqueueAssessment.mockClear();
        const res = await request(app).post(`${BASE}/incidents/${incident.id}/assessment`).set(KEY);
        expect(res.status).toBe(202);
        expect(enqueueAssessment).toHaveBeenCalledWith({
            kind: 'breach',
            id: String(incident.id),
            notify: false,
            force: true,
        });

        assessmentAvailable.mockResolvedValueOnce(false);
        expect((await request(app).post(`${BASE}/incidents/${incident.id}/assessment`).set(KEY)).status).toBe(409);
        expect((await request(app).post(`${BASE}/incidents/999999/assessment`).set(KEY)).status).toBe(404);
    });

    test('an incident with no assessment says why when no model can write one, instead of "pending" forever', async () => {
        const { upsertIncident } = await import('#app/infrastructure/breach/incidentStore.js');
        const { incident } = await upsertIncident({ fingerprint: 'fp-none', title: 't', severity: 'HIGH' });

        expect((await request(app).get(`${BASE}/incidents/${incident.id}`).set(KEY)).body.assessment).toBeNull();

        assessmentAvailable.mockResolvedValue(false);
        try {
        const detail = await request(app).get(`${BASE}/incidents/${incident.id}`).set(KEY);
        expect(detail.body.assessment.error).toMatch(/no model/i);
        const list = await request(app).get(`${BASE}/incidents`).set(KEY);
        expect(list.body.incidents.find(i => i.id === incident.id).assessment.error).toMatch(/no model/i);
        } finally {
            assessmentAvailable.mockResolvedValue(true);
        }
    });
});

describe('Breach Monitor incident list filters', () => {
    async function seedIncidents() {
        const { upsertIncident, updateIncidentStatus } = await import('#app/infrastructure/breach/incidentStore.js');
        const { query } = await import('#app/infrastructure/db/pool.js');
        const { rows: [asset] } = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', 'acme.com') RETURNING id`);
        const make = async (fingerprint, severity, sourceName, assetId = null) =>
            (await upsertIncident({ fingerprint, title: fingerprint, severity, sourceName, assetId })).incident;
        const low = await make(`${asset.id}:leakcheck`, 'LOW', 'leakcheck', asset.id);
        const dark = await make(`${asset.id}:darkweb:abc.onion`, 'HIGH', 'darkweb', asset.id);
        const ransom = await make('x:ransomware:lockbit', 'CRITICAL', 'ransomware.live');
        const ackedCritical = await make('x:hibp', 'CRITICAL', 'hibp');
        await updateIncidentStatus(ackedCritical.id, {
            status: 'ACKNOWLEDGED', statusChangedBy: 't', statusChangedAt: new Date().toISOString(),
        });
        return { asset, low, dark, ransom, ackedCritical };
    }
    const ids = res => res.body.incidents.map(i => i.id);

    test('filters by severity, source, asset and kind, and presents the kind', async () => {
        const seeded = await seedIncidents();
        expect(ids(await request(app).get(`${BASE}/incidents?severity=critical`).set(KEY)).sort())
            .toEqual([seeded.ransom.id, seeded.ackedCritical.id].sort());
        expect(ids(await request(app).get(`${BASE}/incidents?source=hibp`).set(KEY))).toEqual([seeded.ackedCritical.id]);
        expect(ids(await request(app).get(`${BASE}/incidents?assetId=${seeded.asset.id}`).set(KEY)).sort())
            .toEqual([seeded.low.id, seeded.dark.id].sort());
        const darkweb = await request(app).get(`${BASE}/incidents?kind=darkweb`).set(KEY);
        expect(ids(darkweb)).toEqual([seeded.dark.id]);
        expect(darkweb.body.incidents[0].kind).toBe('darkweb');
        expect(ids(await request(app).get(`${BASE}/incidents?kind=other`).set(KEY)).sort())
            .toEqual([seeded.low.id, seeded.ackedCritical.id].sort());
        expect(ids(await request(app).get(`${BASE}/incidents?kind=darkweb,ransomware`).set(KEY)).sort())
            .toEqual([seeded.dark.id, seeded.ransom.id].sort());
        expect((await request(app).get(`${BASE}/incidents?kind=darkweb,leak`).set(KEY)).status).toBe(400);
    });

    test('sorts by severity, then open before acknowledged', async () => {
        const seeded = await seedIncidents();
        const res = await request(app).get(`${BASE}/incidents?sort=severity`).set(KEY);
        expect(ids(res)).toEqual([seeded.ransom.id, seeded.ackedCritical.id, seeded.dark.id, seeded.low.id]);
    });

    test.each([
        ['severity=bad'], ['status=CLOSED'], ['kind=leak'], ['assetId=abc'], ['sort=name'], ['limit=0'], ['limit=501'],
    ])('rejects %s with 400 instead of an empty list', async q => {
        const res = await request(app).get(`${BASE}/incidents?${q}`).set(KEY);
        expect(res.status).toBe(400);
    });
});

describe('Breach Monitor dismiss', () => {
    async function seed(fingerprint) {
        const { upsertIncident } = await import('#app/infrastructure/breach/incidentStore.js');
        return (await upsertIncident({ fingerprint, title: fingerprint, severity: 'HIGH' })).incident;
    }

    test('dismiss resolves the incident and records it as dismissed; resolve records fixed', async () => {
        const noise = await seed('x:darkweb:noise.onion');
        const real = await seed('x:darkweb:real.onion');

        const dismissed = await request(app).post(`${BASE}/incidents/${noise.id}/dismiss`).set(KEY);
        expect(dismissed.status).toBe(200);
        expect(dismissed.body).toMatchObject({ status: 'RESOLVED', resolution: 'dismissed' });
        expect(dismissed.body.resolvedAt).toBeTruthy();

        const fixed = await request(app).post(`${BASE}/incidents/${real.id}/resolve`).set(KEY);
        expect(fixed.body).toMatchObject({ status: 'RESOLVED', resolution: 'fixed' });

        const list = await request(app).get(`${BASE}/incidents?resolution=dismissed`).set(KEY);
        expect(list.body.incidents.map(i => i.id)).toEqual([noise.id]);
    });

    test('a resolved incident cannot be dismissed, and an unknown one is a 404', async () => {
        const incident = await seed('x:darkweb:a.onion');
        await request(app).post(`${BASE}/incidents/${incident.id}/resolve`).set(KEY);
        expect((await request(app).post(`${BASE}/incidents/${incident.id}/dismiss`).set(KEY)).status).toBe(409);
        expect((await request(app).post(`${BASE}/incidents/999999/dismiss`).set(KEY)).status).toBe(404);
        expect((await request(app).get(`${BASE}/incidents?resolution=gone`).set(KEY)).status).toBe(400);
    });

    test('a reopened incident loses its old resolution', async () => {
        const { upsertIncident, getIncident } = await import('#app/infrastructure/breach/incidentStore.js');
        const { query } = await import('#app/infrastructure/db/pool.js');
        const listing = (await upsertIncident({ fingerprint: 'x:ransomware:lockbit', title: 't', severity: 'HIGH' })).incident;
        await request(app).post(`${BASE}/incidents/${listing.id}/dismiss`).set(KEY);
        await query(`UPDATE breach_incidents SET last_seen_at = now() - interval '40 days' WHERE id = @id`, { id: listing.id });
        const { reopened } = await upsertIncident({ fingerprint: 'x:ransomware:lockbit', title: 't', severity: 'HIGH', reopenable: true });
        expect(reopened).toBe(true);
        expect((await getIncident(listing.id)).resolution).toBeNull();
    });
});
