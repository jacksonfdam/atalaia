/**
 * An investigation's results that name a monitored asset become the same
 * dark-web incident the scheduled search would raise, and remember which
 * investigation found them.
 */
import { jest } from '@jest/globals';

const enqueueAssessment = jest.fn(async () => ({ accepted: true, jobId: 'j' }));
jest.unstable_mockModule('#app/application/assessAndNotify.js', () => ({ enqueueAssessment, assessAndNotify: jest.fn() }));

const { test, expect, beforeAll, afterAll, beforeEach } = await import('@jest/globals');
const {
    describeWithDatabase: describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
    truncateAll,
} = await import('../../helpers/postgres.js');

const { schema } = useSchema('correlate_investigation');
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const { query } = await import('#app/infrastructure/db/pool.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const incidents = await import('#app/infrastructure/breach/incidentStore.js');
const { correlateInvestigation } = await import('#app/application/correlateInvestigation.js');

const HOST = 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion';
const RESULTS = [
    { url: `http://${HOST}/t/1`, title: 'acme.com staff list for sale', engine: 'Torgle', hostLabel: 'forum' },
    { url: 'http://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz.onion/', title: 'unrelated market', engine: 'Torgle', hostLabel: null },
];

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
});
afterAll(async () => {
    if (!hasDatabase) return;
    await tearDownSchema(schema);
});
beforeEach(async () => {
    if (!hasDatabase) return;
    await truncateAll();
    process.env.BREACH_MONITOR_ENABLED = 'true';
    invalidateSettings();
    enqueueAssessment.mockClear();
});

async function asset() {
    const { rows: [row] } = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', 'acme.com') RETURNING id`);
    return row;
}

describe('correlateInvestigation', () => {
    test('a result naming an asset raises a dark-web incident that points back at the investigation', async () => {
        const { id: assetId } = await asset();
        const outcome = await correlateInvestigation(31, RESULTS);
        expect(outcome.matched).toBe(1);

        const [incident] = await incidents.listIncidents({ kind: 'darkweb' });
        expect(incident.fingerprint).toBe(`${assetId}:darkweb:${HOST}`);
        expect(incident.sourceName).toBe('investigation');
        expect(incident.assetId).toBe(assetId);
        expect(incident.evidence).toMatchObject({ investigationId: 31, sourceRef: RESULTS[0].url });
        // It alerts like any other new incident.
        expect(enqueueAssessment).toHaveBeenCalledWith(expect.objectContaining({ kind: 'breach', id: incident.id, notify: true }));
    });

    test('the scheduled search seeing the same host later folds in and keeps the investigation link', async () => {
        const { id: assetId } = await asset();
        await correlateInvestigation(31, RESULTS);
        await incidents.upsertIncident({
            fingerprint: `${assetId}:darkweb:${HOST}`, title: 't', severity: 'HIGH', assetId,
            evidence: { assetValue: 'acme.com', sourceRef: `http://${HOST}/t/2` },
        });
        const all = await incidents.listIncidents({});
        expect(all).toHaveLength(1);
        expect(all[0].evidence).toMatchObject({ investigationId: 31, sourceRef: `http://${HOST}/t/2` });
    });

    test('nothing is matched while the Breach Monitor is off', async () => {
        await asset();
        process.env.BREACH_MONITOR_ENABLED = 'false';
        invalidateSettings();
        expect(await correlateInvestigation(31, RESULTS)).toMatchObject({ matched: 0, skipped: 'breach monitor off' });
        expect(await incidents.listIncidents({})).toEqual([]);
    });
});
