/**
 * Integration tests for the passive Recon Monitor API: the feature-flag gate,
 * importing the catalog, listing/filtering dorks, and generating a per-domain
 * recon checklist of scoped search URLs.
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

const { schema } = useSchema('recon_routes');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { initializeDatabase } = cache;
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const { createTools } = await import('#app/interface/mcp/tools.js');
const { upsertFinding } = await import('#app/infrastructure/recon/dorkFindingStore.js');
const { query } = await import('#app/infrastructure/db/pool.js');

const ENV_KEYS = ['RECON_MONITOR_ENABLED', 'SERPAPI_API_KEY'];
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
        expect(res.body.domains.map(d => d.domain)).toEqual(['example.com']);
        const flat = res.body.domains[0].groups.flatMap(g => g.items);
        const runnable = flat.find(i => !i.skipped);
        expect(runnable.query.startsWith('site:example.com ')).toBe(true);
        expect(runnable.url).toContain('google.com/search');
    });

    test('generates one checklist per domain from a pasted list, and reports bad entries', async () => {
        await request(app).post(`${BASE}/catalog/refresh`).set(KEY);
        const res = await request(app)
            .post(`${BASE}/checklist`)
            .set(KEY)
            .send({ domains: 'a.com\nhttps://b.com/x, a.com, nope!' });
        expect(res.status).toBe(200);
        expect(res.body.domains.map(d => d.domain)).toEqual(['a.com', 'b.com']);
        expect(res.body.invalid).toEqual(['nope!']);
    });

    test('leaves out dorks for technology the repositories do not use, and says so', async () => {
        await request(app).post(`${BASE}/catalog/refresh`).set(KEY);
        await query(`INSERT INTO repositories (name, url, provider, primary_language) VALUES ('web','https://github.com/o/web','github','TypeScript')`);
        const res = await request(app).get(`${BASE}/checklist?domain=example.com`).set(KEY);
        const titles = res.body.domains[0].groups.flatMap(g => g.items.map(i => i.title));
        expect(titles.some(t => /jenkins/i.test(t))).toBe(false);
        expect(res.body.stack.omitted.some(o => /jenkins/i.test(o.title))).toBe(true);

        const all = await request(app).get(`${BASE}/checklist?domain=example.com&all=true`).set(KEY);
        expect(all.body.domains[0].groups.flatMap(g => g.items).some(i => /jenkins/i.test(i.title))).toBe(true);
    });

    test('carries a remediation on catalog entries and checklist items', async () => {
        await request(app).post(`${BASE}/catalog/refresh`).set(KEY);
        const { templates } = (await request(app).get(`${BASE}/catalog`).set(KEY)).body;
        expect(templates.every(t => typeof t.remediation === 'string' && t.remediation.length > 0)).toBe(true);
        const res = await request(app).get(`${BASE}/checklist?domain=example.com`).set(KEY);
        const items = res.body.domains[0].groups.flatMap(g => g.items).filter(i => !i.skipped);
        expect(items.every(i => i.remediation)).toBe(true);
    });

    test('switches many catalog dorks at once', async () => {
        await request(app).post(`${BASE}/catalog/refresh`).set(KEY);
        const { templates } = (await request(app).get(`${BASE}/catalog`).set(KEY)).body;
        const ids = templates.map(t => t.id);
        const off = await request(app).patch(`${BASE}/catalog`).set(KEY).send({ ids, enabled: false });
        expect(off.body.updated).toBe(ids.length);
        const after = (await request(app).get(`${BASE}/catalog`).set(KEY)).body.templates;
        expect(after.every(t => t.enabled === false)).toBe(true);
        expect((await request(app).patch(`${BASE}/catalog`).set(KEY).send({ ids: [], enabled: true })).status).toBe(400);
    });

    test('400s a checklist with no domain', async () => {
        const res = await request(app).get(`${BASE}/checklist`).set(KEY);
        expect(res.status).toBe(400);
    });
});

async function seedFinding() {
    const a = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN','ex.com') RETURNING id`);
    const t = await query(
        `INSERT INTO dork_templates (source, external_id, category, dork) VALUES ('t','e','FILES_PASSWORDS','d') RETURNING id`
    );
    const { finding } = await upsertFinding({
        assetId: a.rows[0].id,
        assetValue: 'ex.com',
        templateId: t.rows[0].id,
        category: 'FILES_PASSWORDS',
        provider: 'serpapi',
        url: 'https://ex.com/.env',
        snippet: 'secret',
        verdict: 'match',
        severity: 'CRITICAL',
    });
    return finding.id;
}

describe('Recon Monitor active API', () => {
    test('stores a provider key and returns it masked, never in the clear', async () => {
        const res = await request(app).put(`${BASE}/providers/serpapi`).set(KEY).send({ apiKey: 'abc123secretxyz' });
        expect(res.status).toBe(200);
        expect(res.body.hasKey).toBe(true);
        expect(JSON.stringify(res.body)).not.toContain('abc123secretxyz');
    });

    test('refuses to store a key the environment pins, and marks it read-only', async () => {
        process.env.SERPAPI_API_KEY = 'pinned-key';
        invalidateSettings();

        const put = await request(app).put(`${BASE}/providers/serpapi`).set(KEY).send({ apiKey: 'other' });
        expect(put.status).toBe(409);
        expect(put.body.locked).toBe(true);

        const list = await request(app).get(`${BASE}/providers`).set(KEY);
        const serpapi = list.body.providers.find(p => p.name === 'serpapi');
        expect(serpapi.envLocked).toBe(true);
        expect(serpapi.editable).toBe(false);
    });

    test('acknowledges a finding: OPEN → ACKNOWLEDGED', async () => {
        const id = await seedFinding();
        const res = await request(app).post(`${BASE}/findings/${id}/acknowledge`).set(KEY);
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('ACKNOWLEDGED');
    });

    test('a finding carries the fix of the template that found it, in the list and the detail', async () => {
        const id = await seedFinding();
        await query(`UPDATE dork_templates SET remediation = 'Delete the file.' WHERE external_id = 'e'`);
        expect((await request(app).get(`${BASE}/findings/${id}`).set(KEY)).body.remediation).toBe('Delete the file.');
        const list = await request(app).get(`${BASE}/findings?category=FILES_PASSWORDS`).set(KEY);
        expect(list.body.findings.find(f => f.id === id).remediation).toBe('Delete the file.');
    });

    test('the MCP tool list includes the four recon tools', () => {
        const names = createTools(cache).map(t => t.name);
        for (const name of ['recon_list_dorks', 'recon_checklist', 'recon_list_findings', 'recon_scan']) {
            expect(names).toContain(name);
        }
    });

    test('the recon MCP tools honour the feature flag, like the REST surface', async () => {
        process.env.RECON_MONITOR_ENABLED = 'false';
        invalidateSettings();
        const tools = createTools(cache);
        const scan = tools.find(t => t.name === 'recon_scan');
        const dorks = tools.find(t => t.name === 'recon_list_dorks');
        await expect(scan.handler({})).rejects.toThrow(/disabled/i);
        await expect(dorks.handler({})).rejects.toThrow(/disabled/i);
        delete process.env.RECON_MONITOR_ENABLED;
        invalidateSettings();
    });

    test('the MCP tool list includes the two recon checks tools, the run one declared as a write', () => {
        const tools = createTools(cache);
        const list = tools.find(t => t.name === 'recon_list_checks');
        const run = tools.find(t => t.name === 'recon_run_checks');
        expect(list.annotations.readOnlyHint).toBe(true);
        expect(run.annotations.readOnlyHint).toBe(false);
    });

    test('recon_list_checks honours the filters and returns the fix and reason, nothing raw', async () => {
        const { rows: [asset] } = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', 'acme.com') RETURNING id`);
        const { applyResults } = await import('#app/infrastructure/recon/reconCheckStore.js');
        const { result } = await import('#app/infrastructure/recon/checks/checkResult.js');
        await applyResults({
            assetId: Number(asset.id),
            results: [
                result({ checkId: 'takeover.dangling_provider', subject: 'old.acme.com', state: 'fail' }),
                result({ checkId: 'mail.dmarc_monitor_only', subject: 'acme.com', state: 'fail' }),
            ],
        });
        const tool = createTools(cache).find(t => t.name === 'recon_list_checks');

        const all = await tool.handler({});
        expect(all.count).toBe(2);
        expect(Object.keys(all.checks[0]).sort()).toEqual([
            'assetValue', 'checkId', 'id', 'observedAt', 'reason', 'remediation', 'severity', 'status', 'subject', 'title', 'verdict',
        ]);
        expect((await tool.handler({ severity: 'HIGH' })).checks.map(c => c.checkId)).toEqual(['takeover.dangling_provider']);
        expect((await tool.handler({ checkId: 'mail.dmarc_monitor_only' })).count).toBe(1);
        expect((await tool.handler({ assetId: 99999 })).count).toBe(0);
    });

    test('the recon checks MCP tools honour the feature flag, and run refuses while checks are off', async () => {
        const tools = createTools(cache);
        const list = tools.find(t => t.name === 'recon_list_checks');
        const run = tools.find(t => t.name === 'recon_run_checks');

        process.env.RECON_MONITOR_ENABLED = 'false';
        invalidateSettings();
        await expect(list.handler({})).rejects.toThrow(/disabled/i);
        await expect(run.handler({})).rejects.toThrow(/disabled/i);

        delete process.env.RECON_MONITOR_ENABLED;
        invalidateSettings();
        await expect(run.handler({})).rejects.toThrow(/checks are off/i);
    });

    test('a finding with no assessment says why when no model can write one, instead of "pending" forever', async () => {
        const id = await seedFinding();
        expect((await request(app).get(`${BASE}/findings/${id}`).set(KEY)).body.assessment).toBeNull();

        assessmentAvailable.mockResolvedValue(false);
        try {
        const detail = await request(app).get(`${BASE}/findings/${id}`).set(KEY);
        expect(detail.body.assessment.error).toMatch(/no model/i);
        const list = await request(app).get(`${BASE}/findings`).set(KEY);
        expect(list.body.findings.find(f => f.id === id).assessment.error).toMatch(/no model/i);
        } finally {
            assessmentAvailable.mockResolvedValue(true);
        }
    });

    test('the MCP tools show an agent the assessment and each dork\'s target', async () => {
        const id = await seedFinding();
        await query(`UPDATE dork_findings SET assessment = '{"summary":"s","risk":"HIGH"}'::jsonb WHERE id = @id`, { id });
        const tools = createTools(cache);

        const findings = await tools.find(t => t.name === 'recon_list_findings').handler({});
        expect(findings.findings.find(f => f.id === id).assessment).toEqual({ summary: 's', risk: 'HIGH' });

        const dorks = await tools.find(t => t.name === 'recon_list_dorks').handler({});
        expect(dorks.dorks.length).toBeGreaterThan(0);
        for (const d of dorks.dorks) expect(['domain', 'term']).toContain(d.target);

        const scan = tools.find(t => t.name === 'recon_scan');
        expect(scan.description).toMatch(/watched term/i);
    });

    test('a finding carries its assessment, and regenerate queues a forced, silent job', async () => {
        const id = await seedFinding();
        await query(`UPDATE dork_findings SET assessment = '{"summary":"s","risk":"HIGH"}'::jsonb WHERE id = @id`, { id });

        const got = await request(app).get(`${BASE}/findings/${id}`).set(KEY);
        expect(got.body.assessment).toEqual({ summary: 's', risk: 'HIGH' });

        enqueueAssessment.mockClear();
        const res = await request(app).post(`${BASE}/findings/${id}/assessment`).set(KEY);
        expect(res.status).toBe(202);
        expect(res.body).toEqual({ queued: true });
        expect(enqueueAssessment).toHaveBeenCalledWith({ kind: 'recon', id: String(id), notify: false, force: true });
    });

    test('regenerate is a 404 for an unknown finding and a 409 with no model', async () => {
        expect((await request(app).post(`${BASE}/findings/999999/assessment`).set(KEY)).status).toBe(404);
        const id = await seedFinding();
        assessmentAvailable.mockResolvedValueOnce(false);
        const res = await request(app).post(`${BASE}/findings/${id}/assessment`).set(KEY);
        expect(res.status).toBe(409);
        expect(res.body.error).toBe('assessment_unavailable');
    });
});
