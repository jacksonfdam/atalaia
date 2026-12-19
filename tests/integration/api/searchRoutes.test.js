/**
 * The console's global search: one term across assets, incidents, recon
 * findings and investigations, each section only while its monitor is on, and
 * never through the encrypted evidence.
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

const { schema } = useSchema('search_routes');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const { query } = await import('#app/infrastructure/db/pool.js');
const incidents = await import('#app/infrastructure/breach/incidentStore.js');
const findings = await import('#app/infrastructure/recon/dorkFindingStore.js');
const investigations = await import('#app/infrastructure/darkweb/investigationStore.js');

const FLAGS = ['BREACH_MONITOR_ENABLED', 'RECON_MONITOR_ENABLED', 'DARKWEB_INVESTIGATIONS_ENABLED'];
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
    for (const key of FLAGS) process.env[key] = 'true';
    invalidateSettings();
});

async function seed() {
    const { rows: [acme] } = await query(`INSERT INTO monitored_assets (kind, value, label) VALUES ('DOMAIN', 'acme.com', 'Main site') RETURNING id`);
    const { rows: [other] } = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', 'other.org') RETURNING id`);
    const { rows: [tpl] } = await query(`INSERT INTO dork_templates (source, external_id, dork) VALUES ('t', 'e', 'filetype:env') RETURNING id`);
    const { incident } = await incidents.upsertIncident({
        fingerprint: `${acme.id}:leakcheck`, title: 'Credentials in combolist', severity: 'HIGH', assetId: acme.id,
        sourceName: 'leakcheck', evidence: { assetValue: 'j@acme.com', evidenceHint: 'j**@acme.com:••••' },
    });
    const { finding } = await findings.upsertFinding({
        assetId: acme.id, assetValue: 'acme.com', templateId: tpl.id, category: 'OTHER', provider: 'p',
        url: 'https://acme.com/backup/config.old', title: null, snippet: 'db_pass=hunter2', verdict: 'match', reason: null, severity: 'HIGH',
    });
    await findings.upsertFinding({
        assetId: other.id, assetValue: 'other.org', templateId: tpl.id, category: 'OTHER', provider: 'p',
        url: 'https://other.org/acme.com-mirror', title: null, snippet: null, verdict: 'match', reason: null, severity: 'LOW',
    });
    const investigation = await investigations.create({ query: 'acme.com employees', preset: 'threat_intel' });
    return { acme, other, incident, finding, investigation };
}

describe('GET /api/v1/search', () => {
    test('finds a term across every monitor that is on', async () => {
        const seeded = await seed();
        const res = await request(app).get('/api/v1/search?q=acme.com').set(KEY);
        expect(res.status).toBe(200);
        expect(res.body.searched).toEqual(['assets', 'incidents', 'reconFindings', 'investigations']);
        expect(res.body.results.assets.map(a => a.id)).toEqual([seeded.acme.id]);
        expect(res.body.results.incidents.map(i => i.id)).toEqual([seeded.incident.id]);
        expect(res.body.results.incidents[0].kind).toBe('other');
        expect(res.body.results.reconFindings).toHaveLength(2);
        expect(res.body.results.investigations.map(i => i.id)).toEqual([seeded.investigation.id]);
    });

    test('an email finds the incident that names it', async () => {
        const seeded = await seed();
        const res = await request(app).get('/api/v1/search?q=j@acme.com').set(KEY);
        expect(res.body.results.incidents.map(i => i.id)).toEqual([seeded.incident.id]);
    });

    test('the encrypted evidence is never searched', async () => {
        await seed();
        const res = await request(app).get('/api/v1/search?q=hunter2').set(KEY);
        expect(res.body.results.reconFindings).toEqual([]);
        expect(JSON.stringify(res.body.results)).not.toContain('hunter2');
    });

    test('a scope keeps the asset’s rows and leaves out unscoped investigations', async () => {
        const seeded = await seed();
        const res = await request(app).get(`/api/v1/search?q=acme&assetId=${seeded.acme.id}`).set(KEY);
        expect(res.body.results.reconFindings.map(f => f.id)).toEqual([seeded.finding.id]);
        expect(res.body.searched).not.toContain('investigations');
    });

    test('a monitor that is off is not searched, and says so', async () => {
        await seed();
        delete process.env.BREACH_MONITOR_ENABLED;
        process.env.DARKWEB_INVESTIGATIONS_ENABLED = 'false';
        invalidateSettings();
        const res = await request(app).get('/api/v1/search?q=acme').set(KEY);
        expect(res.body.searched).toEqual(['assets', 'reconFindings']);
        expect(res.body.results.incidents).toBeUndefined();
    });

    test('LIKE wildcards in the term are literal', async () => {
        await seed();
        const res = await request(app).get('/api/v1/search?q=a%25c').set(KEY);
        expect(res.body.results.assets).toEqual([]);
        expect(res.body.results.incidents).toEqual([]);
    });

    test.each([['q=a'], [''], [`q=${'x'.repeat(201)}`], ['q=acme&assetId=x'], ['q=acme&limit=99']])(
        'rejects %s',
        async q => {
            expect((await request(app).get(`/api/v1/search?${q}`).set(KEY)).status).toBe(400);
        }
    );
});

describe('GET /api/v1/search/assets', () => {
    test('lists the live assets a page can be scoped to', async () => {
        const seeded = await seed();
        await query('UPDATE monitored_assets SET deleted_at = now() WHERE id = @id', { id: seeded.other.id });
        const res = await request(app).get('/api/v1/search/assets').set(KEY);
        expect(res.body.assets.map(a => a.value)).toEqual(['acme.com']);
    });

    test('is empty when both monitors are off', async () => {
        await seed();
        process.env.BREACH_MONITOR_ENABLED = 'false';
        process.env.RECON_MONITOR_ENABLED = 'false';
        invalidateSettings();
        expect((await request(app).get('/api/v1/search/assets').set(KEY)).body.assets).toEqual([]);
    });
});
