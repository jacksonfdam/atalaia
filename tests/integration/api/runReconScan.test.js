/**
 * The active recon scan: it scopes each catalog dork to the monitored domain,
 * runs it through the configured providers, records on-domain findings, skips a
 * template that pins a foreign site:, and rotates coverage across runs under the
 * per-run query budget.
 */
import { jest } from '@jest/globals';

const searchMock = jest.fn();
jest.unstable_mockModule('#app/infrastructure/recon/providers/serpApi.js', () => ({
    search: searchMock,
}));
jest.unstable_mockModule('axios', () => ({ default: { post: jest.fn().mockResolvedValue({}), get: jest.fn() } }));

const { test, expect, beforeAll, afterAll, beforeEach } = await import('@jest/globals');
const {
    describeWithDatabase: describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
    truncateAll,
} = await import('../../helpers/postgres.js');

const { schema } = useSchema('run_recon_scan');
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';
process.env.SERPAPI_API_KEY = 'test-serp-key';

const { query } = await import('#app/infrastructure/db/pool.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const { setProviderEnabled } = await import('#app/infrastructure/recon/searchProviderRegistry.js');
const { runReconScan } = await import('#app/application/runReconScan.js');

async function seedAsset() {
    await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN','ex.com')`);
}
async function seedTemplate(externalId, category, dork) {
    const { rows } = await query(
        `INSERT INTO dork_templates (source, external_id, category, dork, enabled)
         VALUES ('t', @e, @c, @d, true) RETURNING id`,
        { e: externalId, c: category, d: dork }
    );
    return rows[0].id;
}

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
});
afterAll(async () => {
    if (!hasDatabase) return;
    await tearDownSchema(schema);
    delete process.env.SERPAPI_API_KEY;
});
beforeEach(async () => {
    if (!hasDatabase) return;
    await truncateAll();
    searchMock.mockReset();
    searchMock.mockResolvedValue({ results: [{ url: 'https://ex.com/.env', title: 'env', snippet: 'secret' }] });
    delete process.env.RECON_MAX_QUERIES_PER_RUN;
    invalidateSettings();
    await setProviderEnabled('serpapi', true, 'test');
});

describe('runReconScan', () => {
    test('scopes each dork to the domain and records on-domain findings', async () => {
        await seedAsset();
        await seedTemplate('a', 'FILES_PASSWORDS', 'filetype:env');

        const result = await runReconScan();

        expect(result.queries).toBe(1);
        expect(result.findings).toBe(1);
        expect(searchMock.mock.calls[0][0]).toBe('site:ex.com filetype:env');
        const { rows } = await query('SELECT count(*)::int AS n FROM dork_findings');
        expect(rows[0].n).toBe(1);

        // The run is recorded, so "new since the last scan" has a scan to point at.
        const { rows: runs } = await query(`SELECT status, finished_at, summary FROM recon_runs WHERE kind = 'dork'`);
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({ status: 'ok', summary: expect.objectContaining({ queries: 1, findings: 1 }) });
        expect(runs[0].finished_at).not.toBeNull();
    });

    test('never targets a third-party domain', async () => {
        await seedAsset();
        await query(`INSERT INTO monitored_assets (kind, value, ownership) VALUES ('DOMAIN','supplier.com','third_party')`);
        await seedTemplate('a', 'FILES_PASSWORDS', 'filetype:env');

        await runReconScan();

        const queries = searchMock.mock.calls.map(c => c[0]);
        expect(queries).toEqual(['site:ex.com filetype:env']);
    });

    test('never queries a template that pins a foreign site:', async () => {
        await seedAsset();
        await seedTemplate('foreign', 'FILES_PASSWORDS', 'site:other.com password');

        const result = await runReconScan();

        expect(result.queries).toBe(0);
        expect(searchMock).not.toHaveBeenCalled();
    });

    test('rotates templates across runs under the query budget', async () => {
        await seedAsset();
        await seedTemplate('t1', 'FILES_PASSWORDS', 'filetype:env');
        await seedTemplate('t2', 'LOGIN_PORTALS', 'inurl:login');
        await seedTemplate('t3', 'ERROR_MESSAGES', 'intext:error');
        process.env.RECON_MAX_QUERIES_PER_RUN = '1';
        invalidateSettings();

        await runReconScan();
        const firstBatch = searchMock.mock.calls.map(c => c[0]);
        searchMock.mockClear();
        await runReconScan();
        const secondBatch = searchMock.mock.calls.map(c => c[0]);

        expect(firstBatch).toHaveLength(1);
        expect(secondBatch).toHaveLength(1);
        expect(secondBatch[0]).not.toBe(firstBatch[0]);
    });

    test('searches opted-in term assets on leak sites, never the others', async () => {
        await seedAsset();
        await query(
            `INSERT INTO monitored_assets (kind, value, recon_enabled) VALUES
               ('EMAIL', 'in@ex.com', true), ('EMAIL', 'out@ex.com', false)`
        );
        await query(
            `INSERT INTO dork_templates (source, external_id, category, dork, target, enabled)
             VALUES ('leak-sites', 'pastebin.com', 'LEAKED_DATA', 'site:pastebin.com {term}', 'term', true)`
        );
        searchMock.mockResolvedValue({
            results: [{ url: 'https://pastebin.com/x', title: 'dump', snippet: 'in@ex.com:pw' }],
        });

        const result = await runReconScan();
        const sent = searchMock.mock.calls.map(c => c[0]);

        expect(sent).toEqual(['site:pastebin.com "in@ex.com"']);
        expect(sent.join(' ')).not.toContain('out@ex.com');
        expect(result.findings).toBe(1);
        const { rows } = await query(
            `SELECT f.verdict, a.value FROM dork_findings f JOIN monitored_assets a ON a.id = f.asset_id`
        );
        expect(rows).toEqual([{ verdict: 'match', value: 'in@ex.com' }]);
    });

    test('rotates term units across runs under the budget', async () => {
        await query(
            `INSERT INTO monitored_assets (kind, value, recon_enabled) VALUES
               ('KEYWORD', 'k1', true), ('KEYWORD', 'k2', true)`
        );
        await query(
            `INSERT INTO dork_templates (source, external_id, category, dork, target, enabled)
             VALUES ('leak-sites', 'pastebin.com', 'LEAKED_DATA', 'site:pastebin.com {term}', 'term', true)`
        );
        searchMock.mockResolvedValue({ results: [] });
        process.env.RECON_MAX_QUERIES_PER_RUN = '1';
        invalidateSettings();

        await runReconScan();
        const first = searchMock.mock.calls.map(c => c[0]);
        searchMock.mockClear();
        await runReconScan();
        const second = searchMock.mock.calls.map(c => c[0]);

        expect([...first, ...second].sort()).toEqual(['site:pastebin.com "k1"', 'site:pastebin.com "k2"']);
    });
});
