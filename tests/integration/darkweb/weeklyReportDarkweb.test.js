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
