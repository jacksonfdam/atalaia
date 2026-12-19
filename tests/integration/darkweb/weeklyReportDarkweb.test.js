/**
 * buildReport feeds the digest's dark-web section from the database: ransomware
 * and dark-web incidents while the Breach Monitor is on, investigations while
 * they are on, and no section at all while both are off.
 */
import { test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import {
    describeWithDatabase as describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
    truncateAll,
} from '../../helpers/postgres.js';

const { schema } = useSchema('weekly_report_darkweb');
const { buildReport } = await import('#app/application/buildReport.js');
const { upsertIncident } = await import('#app/infrastructure/breach/incidentStore.js');
const investigations = await import('#app/infrastructure/darkweb/investigationStore.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');

const cache = { getAll: async () => [] };

beforeAll(async () => { if (hasDatabase) await setUpSchema(schema); });
afterAll(async () => { if (hasDatabase) await tearDownSchema(schema); });
beforeEach(async () => {
    if (!hasDatabase) return;
    await truncateAll();
    delete process.env.BREACH_MONITOR_ENABLED;
    delete process.env.DARKWEB_INVESTIGATIONS_ENABLED;
    invalidateSettings();
});

describe('weekly report: dark-web wiring', () => {
    test('listings, mentions and investigations reach the digest', async () => {
        process.env.BREACH_MONITOR_ENABLED = 'true';
        process.env.DARKWEB_INVESTIGATIONS_ENABLED = 'true';
        invalidateSettings();
        await upsertIncident({ fingerprint: '1:ransomware:lockbit', title: 'acme.com listed by LockBit', severity: 'CRITICAL', sourceName: 'ransomwarelive' });
        await upsertIncident({ fingerprint: '1:darkweb:forum.onion', title: 'Mention of acme.com on forum.onion', severity: 'HIGH', sourceName: 'darkwebsearch' });
        await upsertIncident({ fingerprint: '1:hibp', title: 'HIBP breach', severity: 'HIGH', sourceName: 'hibp' });
        await investigations.create({ query: 'acme leak', preset: 'corporate' });

        const report = await buildReport(cache);
        expect(report.darkweb).toMatchObject({ quiet: false, listings: { count: 1 }, mentions: { count: 1 }, investigations: { count: 1 } });
    });

    test('with the Breach Monitor and investigations off there is no section, and an empty week sends nothing', async () => {
        await upsertIncident({ fingerprint: '1:ransomware:lockbit', title: 'x', severity: 'CRITICAL' });
        expect(await buildReport(cache)).toBeNull();
    });
});

describe('weekly report: breach and recon wiring', () => {
    test('non-dark-web incidents and recon findings reach their sections', async () => {
        process.env.BREACH_MONITOR_ENABLED = 'true';
        process.env.RECON_MONITOR_ENABLED = 'true';
        invalidateSettings();
        const { query } = await import('#app/infrastructure/db/pool.js');
        const findings = await import('#app/infrastructure/recon/dorkFindingStore.js');
        await upsertIncident({ fingerprint: '1:hibp', title: 'HIBP breach', severity: 'HIGH', sourceName: 'hibp' });
        await upsertIncident({ fingerprint: '1:darkweb:forum.onion', title: 'Mention', severity: 'HIGH', sourceName: 'darkwebsearch' });
        const { rows: [asset] } = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', 'acme.com') RETURNING id`);
        const { rows: [tpl] } = await query(`INSERT INTO dork_templates (source, external_id, dork) VALUES ('t', 'e', 'filetype:env') RETURNING id`);
        await findings.upsertFinding({
            assetId: asset.id, assetValue: 'acme.com', templateId: tpl.id, category: 'OTHER', provider: 'p',
            url: 'https://acme.com/.env', title: null, snippet: null, verdict: 'match', reason: null, severity: 'HIGH',
        });

        const report = await buildReport(cache);
        expect(report.breach).toMatchObject({ count: 1, items: [expect.objectContaining({ title: 'HIBP breach' })] });
        expect(report.recon).toMatchObject({ count: 1, items: [expect.objectContaining({ url: 'https://acme.com/.env' })] });
        delete process.env.RECON_MONITOR_ENABLED;
    });

    test('a monitor that is off has no section', async () => {
        process.env.RECON_MONITOR_ENABLED = 'false';
        process.env.DARKWEB_INVESTIGATIONS_ENABLED = 'true';
        invalidateSettings();
        await investigations.create({ query: 'acme leak', preset: 'corporate' });
        const report = await buildReport({ getAll: async () => [{ cve_id: 'CVE-2026-1', status: 'OPEN', severity: 'HIGH' }] });
        expect(report.breach).toBeNull();
        expect(report.recon).toBeNull();
        delete process.env.RECON_MONITOR_ENABLED;
    });
});
