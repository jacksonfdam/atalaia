/**
 * A resolved ransomware incident comes back when the group lists the asset
 * again: a post discovered after the resolution, or a sighting after a month
 * of silence. Re-sightings of the listing already resolved stay quiet.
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

const { schema } = useSchema('incident_reopen');
const { upsertIncident, updateIncidentStatus } = await import('#app/infrastructure/breach/incidentStore.js');
const { query } = await import('#app/infrastructure/db/pool.js');

beforeAll(async () => { if (hasDatabase) await setUpSchema(schema); });
afterAll(async () => { if (hasDatabase) await tearDownSchema(schema); });
beforeEach(async () => { if (hasDatabase) await truncateAll(); });

const listing = (extra = {}) => ({ fingerprint: '1:ransomware:lockbit', title: 'Ransomware listing of Acme by LockBit', severity: 'CRITICAL', reopenable: true, ...extra });

async function resolved() {
    const { incident } = await upsertIncident(listing());
    await updateIncidentStatus(incident.id, { status: 'RESOLVED', statusChangedBy: 'alice', statusChangedAt: new Date(), resolvedAt: new Date() });
    return incident.id;
}

describe('ransomware incident reopening', () => {
    test('the same listing seen again stays resolved and quiet', async () => {
        await resolved();
        const again = await upsertIncident(listing({ discoveredAt: '2020-01-01T00:00:00Z' }));
        expect(again).toMatchObject({ created: false, reopened: false });
        expect(again.incident.status).toBe('RESOLVED');
    });

    test('a post discovered after the resolution reopens it, with the new title', async () => {
        await resolved();
        const again = await upsertIncident(listing({ title: 'Ransomware listing of Acme Labs by LockBit', discoveredAt: new Date(Date.now() + 60_000).toISOString() }));
        expect(again.reopened).toBe(true);
        expect(again.incident).toMatchObject({ status: 'OPEN', title: 'Ransomware listing of Acme Labs by LockBit' });
    });

    test('a sighting after thirty quiet days reopens it, even without a date', async () => {
        const id = await resolved();
        await query("UPDATE breach_incidents SET last_seen_at = now() - interval '31 days' WHERE id = @id", { id });
        expect((await upsertIncident(listing())).reopened).toBe(true);
    });

    test('incidents that are not reopenable never reopen', async () => {
        const { incident } = await upsertIncident({ fingerprint: '1:hibp', title: 'x', severity: 'HIGH' });
        await updateIncidentStatus(incident.id, { status: 'RESOLVED', statusChangedBy: 'alice', statusChangedAt: new Date(), resolvedAt: new Date() });
        await query("UPDATE breach_incidents SET last_seen_at = now() - interval '90 days' WHERE id = @id", { id: incident.id });
        expect((await upsertIncident({ fingerprint: '1:hibp', title: 'x', severity: 'HIGH' })).reopened).toBe(false);
    });
});
