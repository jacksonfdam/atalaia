/**
 * The recon checks REST surface: list with filters, read one, triage, and the
 * on-demand run behind its own switch.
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

const { schema } = useSchema('recon_checks_api');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const { query } = await import('#app/infrastructure/db/pool.js');
const { stopBoss } = await import('#app/infrastructure/queue/boss.js');
const runs = await import('#app/infrastructure/recon/reconRunStore.js');
const store = await import('#app/infrastructure/recon/reconCheckStore.js');
const { result } = await import('#app/infrastructure/recon/checks/checkResult.js');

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
    await stopBoss();
    await tearDownSchema(schema);
});
beforeEach(async () => {
    if (!hasDatabase) return;
    await truncateAll();
    process.env.RECON_MONITOR_ENABLED = 'true';
    delete process.env.RECON_CHECKS_ENABLED;
    invalidateSettings();
});

async function asset(value = 'acme.com') {
    const { rows: [row] } = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', @value) RETURNING id`, { value });
    return Number(row.id);
}
const fail = (checkId, subject, over = {}) => result({ checkId, subject, state: 'fail', ...over });
async function seed() {
    const assetId = await asset();
    const out = await store.applyResults({
        assetId,
        results: [
            fail('takeover.dangling_provider', 'old.acme.com', { evidence: { target: 't.azurewebsites.net' } }),
            fail('mail.dmarc_monitor_only', 'acme.com'),
            fail('mail.spf_missing', 'acme.com', { verdict: 'unverified', reason: 'cannot tell' }),
        ],
    });
    return { assetId, byCheck: Object.fromEntries(out.opened.map(c => [c.checkId, c])) };
}

describe('GET /checks', () => {
    test('lists checks with the switch, the last run and its coverage', async () => {
        const { assetId } = await seed();
        const run = await runs.startRun('checks');
        await runs.finishRun(run.id, { status: 'ok', summary: { domains: { 'acme.com': { hosts: 3, takeover: 'checked', mail: 'ok' } } } });

        const res = await request(app).get(`${BASE}/checks`).set(KEY);
        expect(res.status).toBe(200);
        expect(res.body.enabled).toBe(false);
        expect(res.body.lastRun).toMatchObject({ kind: 'checks', status: 'ok' });
        expect(res.body.coverage['acme.com']).toMatchObject({ hosts: 3, takeover: 'checked' });
        expect(res.body.checks).toHaveLength(3);
        expect(res.body.checks.every(c => c.assetId === assetId)).toBe(true);
    });

    test('coverage is an empty object before any run', async () => {
        const res = await request(app).get(`${BASE}/checks`).set(KEY);
        expect(res.body).toMatchObject({ lastRun: null, coverage: {}, checks: [] });
    });

    test('filters by assetId, status, severity and checkId', async () => {
        const { assetId, byCheck } = await seed();
        await store.setStatus(byCheck['mail.dmarc_monitor_only'].id, 'ACKNOWLEDGED', {});
        const get = qs => request(app).get(`${BASE}/checks?${qs}`).set(KEY);

        expect((await get(`assetId=${assetId}`)).body.checks).toHaveLength(3);
        expect((await get('assetId=9999')).body.checks).toHaveLength(0);
        expect((await get('status=ACKNOWLEDGED')).body.checks.map(c => c.checkId)).toEqual(['mail.dmarc_monitor_only']);
        expect((await get('severity=HIGH')).body.checks.map(c => c.checkId)).toEqual(['takeover.dangling_provider']);
        expect((await get('checkId=mail.spf_missing')).body.checks).toHaveLength(1);
    });

    test.each(['assetId=abc', 'severity=SEVERE', 'status=DONE', 'checkId=nope.nothing'])('400 on a bad filter: %s', async qs => {
        expect((await request(app).get(`${BASE}/checks?${qs}`).set(KEY)).status).toBe(400);
    });

    test('a check never exposes more than the Check fields', async () => {
        await seed();
        const [check] = (await request(app).get(`${BASE}/checks?checkId=takeover.dangling_provider`).set(KEY)).body.checks;
        expect(Object.keys(check).sort()).toEqual([
            'acknowledgedAt', 'assetId', 'assetValue', 'checkId', 'evidence', 'family', 'firstObservedAt', 'id', 'notifiedAt',
            'notifiedChannels', 'observedAt', 'reason', 'remediation', 'resolvedAt', 'resolvedBy', 'severity', 'status', 'subject',
            'title', 'verdict',
        ]);
    });

    test('403 feature_disabled while the recon monitor is off', async () => {
        process.env.RECON_MONITOR_ENABLED = 'false';
        invalidateSettings();
        const res = await request(app).get(`${BASE}/checks`).set(KEY);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('feature_disabled');
    });
});

describe('GET /checks/:id and triage', () => {
    test('404 for an unknown id and for a non-numeric one', async () => {
        expect((await request(app).get(`${BASE}/checks/99999`).set(KEY)).status).toBe(404);
        expect((await request(app).get(`${BASE}/checks/abc`).set(KEY)).status).toBe(404);
    });

    test('reads one, acknowledges, then resolves as an operator', async () => {
        const { byCheck } = await seed();
        const { id } = byCheck['takeover.dangling_provider'];

        expect((await request(app).get(`${BASE}/checks/${id}`).set(KEY)).body).toMatchObject({ id, status: 'OPEN' });
        const ack = await request(app).post(`${BASE}/checks/${id}/acknowledge`).set(KEY);
        expect(ack.status).toBe(200);
        expect(ack.body.status).toBe('ACKNOWLEDGED');

        const done = await request(app).post(`${BASE}/checks/${id}/resolve`).set(KEY);
        expect(done.status).toBe(200);
        expect(done.body).toMatchObject({ status: 'RESOLVED', resolvedBy: 'operator' });
    });

    test('409 on a bad transition and 404 on an unknown id', async () => {
        const { byCheck } = await seed();
        const { id } = byCheck['mail.dmarc_monitor_only'];
        await request(app).post(`${BASE}/checks/${id}/resolve`).set(KEY);
        expect((await request(app).post(`${BASE}/checks/${id}/resolve`).set(KEY)).status).toBe(409);
        expect((await request(app).post(`${BASE}/checks/${id}/acknowledge`).set(KEY)).status).toBe(409);
        expect((await request(app).post(`${BASE}/checks/99999/acknowledge`).set(KEY)).status).toBe(404);
        expect((await request(app).post(`${BASE}/checks/99999/resolve`).set(KEY)).status).toBe(404);
    });
});

describe('runs and the on-demand scan', () => {
    test('GET /runs?kind=checks returns checks runs', async () => {
        const run = await runs.startRun('checks');
        await runs.finishRun(run.id, { status: 'ok' });
        const res = await request(app).get(`${BASE}/runs?kind=checks`).set(KEY);
        expect(res.status).toBe(200);
        expect(res.body.runs).toHaveLength(1);
        expect(res.body.runs[0].kind).toBe('checks');
    });

    test('POST /checks/scan is refused while checks are off, with a hint', async () => {
        const res = await request(app).post(`${BASE}/checks/scan`).set(KEY);
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/off/);
        expect(res.body.hint).toMatch(/RECON_CHECKS_ENABLED/);
    });

    test('POST /checks/scan queues once (202) and refuses a second while it is queued (409)', async () => {
        process.env.RECON_CHECKS_ENABLED = 'true';
        invalidateSettings();
        const first = await request(app).post(`${BASE}/checks/scan`).set(KEY);
        expect(first.status).toBe(202);
        expect(first.body.accepted).toBe(true);
        const second = await request(app).post(`${BASE}/checks/scan`).set(KEY);
        expect(second.status).toBe(409);
        const state = await request(app).get(`${BASE}/checks/scan`).set(KEY);
        expect(state.status).toBe(200);
    });
});
