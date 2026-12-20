import { jest } from '@jest/globals';
import { runReconChecks } from '#app/application/runReconChecks.js';
import { result } from '#app/infrastructure/recon/checks/checkResult.js';
import { NEEDS_PROBE } from '#app/infrastructure/recon/checks/takeover.js';

const ASSET = { id: 1, kind: 'DOMAIN', value: 'acme.com', ownership: 'owned' };
const emptyOutcome = { opened: [], reopened: [], upgraded: [], refreshed: 0, resolved: 0, unknown: 0 };
const check = (over = {}) => ({ id: 10, checkId: 'takeover.dangling_provider', subject: 'old.acme.com', severity: 'HIGH', verdict: 'confirmed', notifiedAt: null, ...over });

function setup({ settings = {}, assets = [ASSET], inventory = [], openSubjects = [], families, outcome = emptyOutcome } = {}) {
    const values = { 'reconMonitor.checksEnabled': true, 'reconMonitor.takeoverHttpProbe': false, 'reconMonitor.notifyMinSeverity': 'HIGH', ...settings };
    const takeover = jest.fn(async () => []);
    const mail = jest.fn(async () => []);
    const deps = {
        getSetting: jest.fn(async key => values[key]),
        enabledAssets: jest.fn(async () => assets),
        startRun: jest.fn(async () => ({ id: 99 })),
        finishRun: jest.fn(async () => ({})),
        listSurface: jest.fn(async () => inventory.map(value => ({ kind: 'subdomain', value }))),
        openSubjects: jest.fn(async () => openSubjects),
        applyResults: jest.fn(async () => outcome),
        resolverFromSettings: jest.fn(async () => ({ resolver: true })),
        createProbe: jest.fn(() => async () => null),
        notifyReconCheck: jest.fn(async () => [{ channel: 'slack', ok: true }]),
        markNotified: jest.fn(async () => {}),
        loadFamilies: jest.fn(async () => families ?? [{ family: 'takeover', evaluate: takeover }, { family: 'mail', evaluate: mail }]),
    };
    return { deps, takeover, mail };
}

describe('runReconChecks', () => {
    test('skips when checks are off, and when there is no owned domain', async () => {
        expect(await runReconChecks({}, setup({ settings: { 'reconMonitor.checksEnabled': false } }).deps)).toEqual({ skipped: 'checks are off' });
        const none = setup({ assets: [{ ...ASSET, ownership: 'third_party' }, { id: 2, kind: 'EMAIL', value: 'a@acme.com', ownership: 'owned' }] });
        expect(await runReconChecks({}, none.deps)).toMatchObject({ skipped: 'nothing to do' });
        expect(none.deps.startRun).not.toHaveBeenCalled();
    });

    test('an open finding\'s host is evaluated even when it fell out of the inventory', async () => {
        const { deps, takeover } = setup({ inventory: ['a.acme.com'], openSubjects: ['gone.acme.com'] });
        await runReconChecks({}, deps);
        expect(takeover).toHaveBeenCalledTimes(1);
        const [asset, context] = takeover.mock.calls[0];
        expect(asset.value).toBe('acme.com');
        expect([...context.hosts].sort()).toEqual(['a.acme.com', 'gone.acme.com']);
        expect(deps.openSubjects).toHaveBeenCalledWith(1, 'takeover');
    });

    test('open subjects survive the 1000-host cap', async () => {
        const inventory = Array.from({ length: 1200 }, (_, i) => `h${i}.acme.com`);
        const { deps, takeover } = setup({ inventory, openSubjects: ['z-open.acme.com'] });
        await runReconChecks({}, deps);
        const { hosts } = takeover.mock.calls[0][1];
        expect(hosts).toHaveLength(1000);
        expect(hosts).toContain('z-open.acme.com');
    });

    test('a failing family does not block the other, its results are not applied, and the run is partial', async () => {
        const mailResults = [result({ checkId: 'mail.spf_missing', subject: 'acme.com', state: 'fail' })];
        const { deps } = setup({
            families: [
                { family: 'takeover', evaluate: async () => { throw new Error('resolver exploded'); } },
                { family: 'mail', evaluate: async () => mailResults },
            ],
        });
        const out = await runReconChecks({}, deps);
        expect(out.status).toBe('partial');
        expect(out.errors[0]).toMatch(/takeover for acme.com: resolver exploded/);
        expect(deps.applyResults).toHaveBeenCalledWith({ assetId: 1, results: mailResults });
        expect(deps.finishRun.mock.calls[0][1].summary.domains['acme.com']).toMatchObject({ takeover: 'error', mail: 'ok' });
    });

    test('alerts only confirmed findings at or above the threshold', async () => {
        const outcome = {
            ...emptyOutcome,
            opened: [
                check({ id: 1 }),
                check({ id: 2, severity: 'MEDIUM' }),
                check({ id: 3, verdict: 'unverified' }),
                check({ id: 4, notifiedAt: new Date() }),
            ],
            reopened: [check({ id: 5 })],
        };
        const { deps } = setup({ outcome });
        const out = await runReconChecks({}, deps);
        expect(deps.notifyReconCheck.mock.calls.map(c => c[0].id)).toEqual([1, 5]);
        expect(deps.markNotified.mock.calls.map(c => c[0])).toEqual([1, 5]);
        expect(out).toMatchObject({ opened: 4, reopened: 1 });
    });

    test('a lowered threshold alerts newly found MEDIUM findings', async () => {
        const { deps } = setup({ settings: { 'reconMonitor.notifyMinSeverity': 'MEDIUM' }, outcome: { ...emptyOutcome, opened: [check({ id: 2, severity: 'MEDIUM' })] } });
        await runReconChecks({}, deps);
        expect(deps.notifyReconCheck).toHaveBeenCalledTimes(1);
    });

    test('an upgraded row alerts once, and is marked notified', async () => {
        const { deps } = setup({ outcome: { ...emptyOutcome, upgraded: [check({ id: 8 })] } });
        await runReconChecks({}, deps);
        expect(deps.notifyReconCheck).toHaveBeenCalledTimes(1);
        expect(deps.markNotified).toHaveBeenCalledWith(8, [{ channel: 'slack', ok: true }]);
    });

    test('a notifier that throws still marks the finding notified and the run carries on', async () => {
        const { deps } = setup({ outcome: { ...emptyOutcome, opened: [check({ id: 1 }), check({ id: 2 })] } });
        deps.notifyReconCheck.mockRejectedValueOnce(new Error('all channels down'));
        const out = await runReconChecks({}, deps);
        expect(deps.markNotified.mock.calls.map(c => c[0])).toEqual([1, 2]);
        expect(out.status).toBe('ok');
    });

    test('a domain with no inventory and no open findings says so rather than reading clean', async () => {
        const { deps } = setup({ inventory: [], openSubjects: [] });
        await runReconChecks({}, deps);
        expect(deps.finishRun.mock.calls[0][1].summary.domains['acme.com']).toMatchObject({ hosts: 0, takeover: 'no subdomain inventory' });
    });

    test('needsProbe is counted when the probe is off, and the probe is only built when its setting is on', async () => {
        const unknown = result({ checkId: 'takeover.provider_error_page', subject: 'docs.acme.com', state: 'unknown', reason: NEEDS_PROBE });
        const off = setup({ inventory: ['docs.acme.com'], families: [{ family: 'takeover', evaluate: async () => [unknown] }], outcome: { ...emptyOutcome, unknown: 1 } });
        await runReconChecks({}, off.deps);
        expect(off.deps.createProbe).not.toHaveBeenCalled();
        expect(off.deps.finishRun.mock.calls[0][1].summary.domains['acme.com']).toMatchObject({ needsProbe: 1, unknown: 1, takeover: 'checked' });

        const on = setup({ settings: { 'reconMonitor.takeoverHttpProbe': true }, inventory: ['docs.acme.com'] });
        await runReconChecks({}, on.deps);
        expect(on.deps.createProbe).toHaveBeenCalledTimes(1);
        expect(typeof on.takeover.mock.calls[0][1].probe).toBe('function');
    });

    test('unknown results alert nothing and are counted', async () => {
        const { deps } = setup({ outcome: { ...emptyOutcome, unknown: 3 } });
        await runReconChecks({}, deps);
        expect(deps.notifyReconCheck).not.toHaveBeenCalled();
        expect(deps.finishRun.mock.calls[0][1].summary.domains['acme.com'].unknown).toBe(3);
    });

    test('a store failure for one domain is an error, the other domain still runs, status partial', async () => {
        const other = { ...ASSET, id: 2, value: 'other.org' };
        const { deps } = setup({ assets: [ASSET, other] });
        deps.applyResults.mockRejectedValueOnce(new Error('db down')).mockResolvedValue(emptyOutcome);
        const out = await runReconChecks({}, deps);
        expect(deps.applyResults).toHaveBeenCalledTimes(2);
        expect(out).toMatchObject({ status: 'partial', domains: 2 });
        expect(out.errors[0]).toMatch(/acme.com/);
    });

    test('reports progress per domain', async () => {
        const onProgress = jest.fn();
        const { deps } = setup({ assets: [ASSET, { ...ASSET, id: 2, value: 'other.org' }] });
        await runReconChecks({ onProgress }, deps);
        expect(onProgress.mock.calls.map(c => c[0].done)).toEqual([1, 2]);
    });
});
