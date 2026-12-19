/**
 * The assessment writes on both stores: setAssessment, markNotified and
 * clearNotified, for breach incidents and dork findings alike.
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

const { schema } = useSchema('assessment_stores');
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const { query } = await import('#app/infrastructure/db/pool.js');
const incidents = await import('#app/infrastructure/breach/incidentStore.js');
const findings = await import('#app/infrastructure/recon/dorkFindingStore.js');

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
});

const ASSESSMENT = { summary: 's', risk: 'HIGH', reasoning: 'r', nextSteps: ['x'], model: 'm', generatedAt: '2026-12-16T00:00:00Z' };

async function seed() {
    const { rows: [asset] } = await query(`INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', 'ex.com') RETURNING id`);
    const { rows: [tpl] } = await query(
        `INSERT INTO dork_templates (source, external_id, dork) VALUES ('t', 'e', 'filetype:env') RETURNING id`
    );
    const { incident } = await incidents.upsertIncident({ fingerprint: 'fp', title: 't', severity: 'HIGH', assetId: asset.id });
    const { finding } = await findings.upsertFinding({
        assetId: asset.id, assetValue: 'ex.com', templateId: tpl.id, category: 'OTHER', provider: 'p',
        url: 'https://ex.com/a', title: null, snippet: null, verdict: 'match', reason: null, severity: 'HIGH',
    });
    return { incident, finding };
}

describe('assessment store writes', () => {
    test('a new incident and finding start un-notified and un-assessed', async () => {
        const { incident, finding } = await seed();
        expect(incident.notifiedAt).toBeNull();
        expect(incident.assessment).toBeNull();
        expect(finding.notifiedAt).toBeNull();
    });

    test.each([
        ['incident', () => incidents, (s) => s.incident.id, id => incidents.getIncident(id)],
        ['finding', () => findings, (s) => s.finding.id, id => findings.getFinding(id)],
    ])('%s: set, mark and (incidents only) clear', async (_name, mod, idOf, load) => {
        const seeded = await seed();
        const id = idOf(seeded);

        await mod().setAssessment(id, ASSESSMENT);
        expect((await load(id)).assessment).toEqual(ASSESSMENT);

        await mod().markNotified(id);
        expect((await load(id)).notifiedAt).not.toBeNull();

        expect((await load(id)).notifiedChannels).toBeNull();

        const channels = [{ channel: 'slack', ok: true }, { channel: 'teams', ok: false }];
        await mod().markNotified(id, channels);
        expect((await load(id)).notifiedChannels).toEqual(channels);

        if (mod().clearNotified) {
            await mod().clearNotified(id);
            const cleared = await load(id);
            expect(cleared.notifiedAt).toBeNull();
            expect(cleared.notifiedChannels).toBeNull();
        }
    });

    test('only an incident can be re-announced: a recon finding never escalates', () => {
        expect(typeof incidents.clearNotified).toBe('function');
        expect(findings.clearNotified).toBeUndefined();
    });
});
