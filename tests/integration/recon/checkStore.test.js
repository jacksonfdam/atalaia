/**
 * The recon_checks lifecycle: a fail opens, a repeat refreshes, a pass clears by
 * proof, an unknown touches nothing, an auto-cleared finding reopens when the
 * problem returns, and an operator's resolve stays resolved.
 */
const { test, expect, beforeAll, afterAll, beforeEach } = await import('@jest/globals');
const {
    describeWithDatabase: describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
    truncateAll,
} = await import('../../helpers/postgres.js');

const { schema } = useSchema('recon_checks_store');
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { query } = await import('#app/infrastructure/db/pool.js');
const store = await import('#app/infrastructure/recon/reconCheckStore.js');
const { result } = await import('#app/infrastructure/recon/checks/checkResult.js');
const { Status } = await import('#app/domain/enums/Status.js');

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
    await cache.initializeDatabase();
});
afterAll(async () => {
    if (!hasDatabase) return;
    await tearDownSchema(schema);
});
beforeEach(async () => {
    if (!hasDatabase) return;
    await truncateAll();
});

async function asset(value = 'acme.com', ownership = 'owned') {
    const { rows: [row] } = await query(
        `INSERT INTO monitored_assets (kind, value, ownership) VALUES ('DOMAIN', @value, @ownership) RETURNING id`,
        { value, ownership }
    );
    return Number(row.id);
}
const take = (state, over = {}) =>
    result({ checkId: 'takeover.dangling_provider', subject: 'old.acme.com', state, evidence: { target: 't1.azurewebsites.net' }, ...over });
const apply = (assetId, ...results) => store.applyResults({ assetId, results });
const only = outcome => outcome.opened[0] ?? outcome.reopened[0];

describe('recon checks lifecycle', () => {
    test('a fail inserts an OPEN finding and returns it in opened', async () => {
        const assetId = await asset();
        const outcome = await apply(assetId, take('fail'));
        expect(outcome.opened).toHaveLength(1);
        expect(outcome.opened[0]).toMatchObject({
            assetId, assetValue: 'acme.com', checkId: 'takeover.dangling_provider', family: 'takeover', subject: 'old.acme.com',
            severity: 'HIGH', verdict: 'confirmed', status: Status.OPEN, resolvedBy: null, notifiedAt: null,
            evidence: { target: 't1.azurewebsites.net' },
        });
        expect(outcome.opened[0].remediation.length).toBeGreaterThan(20);
        expect(outcome.opened[0].title).toMatch(/takeover|deleted|resource/i);
    });

    test('a repeat fail refreshes evidence, severity and reason, and leaves status and acknowledged_at alone', async () => {
        const assetId = await asset();
        const { id } = only(await apply(assetId, take('fail')));
        await store.setStatus(id, Status.ACKNOWLEDGED, {});
        const outcome = await apply(assetId, take('fail', { severity: 'CRITICAL', evidence: { target: 't2.azurewebsites.net' }, reason: 'newer' }));
        expect(outcome.opened).toEqual([]);
        expect(outcome.refreshed).toBe(1);
        const row = await store.getCheck(id);
        expect(row).toMatchObject({ status: Status.ACKNOWLEDGED, severity: 'CRITICAL', reason: 'newer', evidence: { target: 't2.azurewebsites.net' } });
        expect(row.acknowledgedAt).not.toBeNull();
    });

    test('a pass auto-resolves OPEN and ACKNOWLEDGED findings with resolved_by auto', async () => {
        const assetId = await asset();
        const a = only(await apply(assetId, take('fail', { subject: 'a.acme.com' })));
        const b = only(await apply(assetId, take('fail', { subject: 'b.acme.com' })));
        await store.setStatus(b.id, Status.ACKNOWLEDGED, {});
        const outcome = await apply(assetId, take('pass', { subject: 'a.acme.com' }), take('pass', { subject: 'b.acme.com' }));
        expect(outcome.resolved).toBe(2);
        for (const id of [a.id, b.id]) {
            expect(await store.getCheck(id)).toMatchObject({ status: Status.RESOLVED, resolvedBy: 'auto' });
        }
    });

    test('an unknown never changes a row and is counted', async () => {
        const assetId = await asset();
        const { id } = only(await apply(assetId, take('fail')));
        const before = await store.getCheck(id);
        const outcome = await apply(assetId, take('unknown', { reason: 'a DNS lookup failed' }));
        expect(outcome).toMatchObject({ unknown: 1, resolved: 0, refreshed: 0 });
        expect(await store.getCheck(id)).toEqual(before);
    });

    test('an auto-resolved finding reopens on a fail, clears notified_at, and appears in reopened', async () => {
        const assetId = await asset();
        const { id } = only(await apply(assetId, take('fail')));
        await store.markNotified(id, [{ channel: 'slack', ok: true }]);
        await apply(assetId, take('pass'));
        const outcome = await apply(assetId, take('fail'));
        expect(outcome.reopened.map(c => c.id)).toEqual([id]);
        expect(await store.getCheck(id)).toMatchObject({ status: Status.OPEN, resolvedBy: null, resolvedAt: null, notifiedAt: null, notifiedChannels: null });
    });

    test('an operator-resolved finding stays resolved on a fail', async () => {
        const assetId = await asset();
        const { id } = only(await apply(assetId, take('fail')));
        await store.setStatus(id, Status.RESOLVED, { resolvedBy: 'operator' });
        const outcome = await apply(assetId, take('fail'));
        expect(outcome.opened).toEqual([]);
        expect(outcome.reopened).toEqual([]);
        expect(await store.getCheck(id)).toMatchObject({ status: Status.RESOLVED, resolvedBy: 'operator' });
    });

    test('a never-notified unverified row that becomes confirmed is returned in upgraded; a notified one is not', async () => {
        const assetId = await asset();
        const lookup = (verdict, subject = 'acme.com') =>
            result({ checkId: 'mail.spf_lookup_limit', subject, state: 'fail', verdict, reason: verdict === 'unverified' ? 'count incomplete' : null });
        const first = only(await apply(assetId, lookup('unverified')));
        const upgraded = await apply(assetId, lookup('confirmed'));
        expect(upgraded.upgraded.map(c => c.id)).toEqual([first.id]);
        expect(upgraded.upgraded[0].verdict).toBe('confirmed');

        const second = only(await apply(assetId, lookup('unverified', 'other.com')));
        await store.markNotified(second.id, []);
        const again = await apply(assetId, lookup('confirmed', 'other.com'));
        expect(again.upgraded).toEqual([]);
    });

    test('a pass for a subject with no row is a no-op', async () => {
        const assetId = await asset();
        expect(await apply(assetId, take('pass'))).toMatchObject({ opened: [], reopened: [], upgraded: [], refreshed: 0, resolved: 0, unknown: 0 });
        expect(await store.listChecks({})).toEqual([]);
    });
});

describe('alerts owed', () => {
    const HIGH = 3;
    const spf = (severity, over = {}) => result({ checkId: 'mail.spf_missing', subject: 'acme.com', state: 'fail', severity, ...over });
    const owed = async () => (await store.owedAlerts()).map(c => c.id);

    test('a new confirmed finding at or above the threshold is owed; below it, unverified or without a threshold is not', async () => {
        const assetId = await asset();
        const out = await store.applyResults({
            assetId,
            alertThreshold: HIGH,
            results: [
                take('fail'),
                take('fail', { subject: 'low.acme.com', severity: 'MEDIUM' }),
                take('fail', { subject: 'unv.acme.com', verdict: 'unverified', reason: 'x' }),
            ],
        });
        expect(await owed()).toEqual([out.opened.find(c => c.subject === 'old.acme.com').id]);
        const other = await asset('other.org');
        await store.applyResults({ assetId: other, results: [take('fail')] });
        expect(await owed()).toHaveLength(1);
    });

    test('owed survives until markNotified, which clears it', async () => {
        const assetId = await asset();
        const { opened } = await store.applyResults({ assetId, alertThreshold: HIGH, results: [take('fail')] });
        await store.applyResults({ assetId, alertThreshold: HIGH, results: [take('fail')] }); // a retry after a crash: refreshed, still owed
        expect(await owed()).toEqual([opened[0].id]);
        await store.markNotified(opened[0].id, []);
        expect(await owed()).toEqual([]);
    });

    test('a refresh that lifts a never-notified row to the threshold makes it owed', async () => {
        const assetId = await asset();
        await store.applyResults({ assetId, alertThreshold: 2, results: [spf('LOW')] });
        expect(await owed()).toEqual([]);
        const out = await store.applyResults({ assetId, alertThreshold: 2, results: [spf('MEDIUM')] });
        expect(out.upgraded).toHaveLength(1);
        expect(await owed()).toEqual([out.upgraded[0].id]);
    });

    test('a reopened finding is owed again, and a resolved one is not drained', async () => {
        const assetId = await asset();
        const { opened } = await store.applyResults({ assetId, alertThreshold: HIGH, results: [take('fail')] });
        await store.markNotified(opened[0].id, []);
        await store.applyResults({ assetId, alertThreshold: HIGH, results: [take('pass')] });
        await store.applyResults({ assetId, alertThreshold: HIGH, results: [take('fail')] });
        expect(await owed()).toEqual([opened[0].id]);
        await store.setStatus(opened[0].id, Status.RESOLVED, {});
        expect(await owed()).toEqual([]);
    });
});

describe('recon checks reads', () => {
    test('listChecks filters by asset, status, severity and check id', async () => {
        const a = await asset('acme.com');
        const b = await asset('other.org');
        await apply(a, take('fail'), result({ checkId: 'mail.dmarc_monitor_only', subject: 'acme.com', state: 'fail' }));
        await apply(b, take('fail', { subject: 'z.other.org' }));
        expect(await store.listChecks({})).toHaveLength(3);
        expect(await store.listChecks({ assetId: a })).toHaveLength(2);
        expect((await store.listChecks({ severity: 'LOW' })).map(c => c.checkId)).toEqual(['mail.dmarc_monitor_only']);
        expect(await store.listChecks({ checkId: 'takeover.dangling_provider' })).toHaveLength(2);
        expect(await store.listChecks({ status: Status.RESOLVED })).toEqual([]);
    });

    test('listChecks hides a soft-deleted asset and a third_party asset', async () => {
        const live = await asset('acme.com');
        const gone = await asset('gone.com');
        const vendor = await asset('vendor.com', 'third_party');
        for (const id of [live, gone, vendor]) await apply(id, take('fail'));
        await query('UPDATE monitored_assets SET deleted_at = now() WHERE id = @id', { id: gone });
        const rows = await store.listChecks({});
        expect(rows.map(c => c.assetValue)).toEqual(['acme.com']);
    });

    test('openSubjects returns only OPEN and ACKNOWLEDGED subjects of that family', async () => {
        const assetId = await asset();
        const open = only(await apply(assetId, take('fail', { subject: 'open.acme.com' })));
        const ack = only(await apply(assetId, take('fail', { subject: 'ack.acme.com' })));
        const done = only(await apply(assetId, take('fail', { subject: 'done.acme.com' })));
        await apply(assetId, result({ checkId: 'mail.spf_missing', subject: 'acme.com', state: 'fail' }));
        await store.setStatus(ack.id, Status.ACKNOWLEDGED, {});
        await store.setStatus(done.id, Status.RESOLVED, { resolvedBy: 'operator' });
        expect((await store.openSubjects(assetId, 'takeover')).sort()).toEqual(['ack.acme.com', open.subject]);
        expect(await store.openSubjects(assetId, 'mail')).toEqual(['acme.com']);
    });

    test('getCheck is null for an unknown id', async () => {
        expect(await store.getCheck(999999)).toBeNull();
    });
});
