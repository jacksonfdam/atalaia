import { jest } from '@jest/globals';
import { runReconChecks } from '#app/application/runReconChecks.js';
import { result } from '#app/infrastructure/recon/checks/checkResult.js';
import { NEEDS_PROBE } from '#app/infrastructure/recon/checks/takeover.js';

const ASSET = { id: 1, kind: 'DOMAIN', value: 'acme.com', ownership: 'owned' };
const emptyOutcome = { opened: [], reopened: [], upgraded: [], refreshed: 0, resolved: 0, unknown: 0 };
const check = (over = {}) => ({ id: 10, checkId: 'takeover.dangling_provider', subject: 'old.acme.com', severity: 'HIGH', verdict: 'confirmed', notifiedAt: null, ...over });

function setup({ settings = {}, assets = [ASSET], inventory = [], openSubjects = [], families, outcome = emptyOutcome, owed = [] } = {}) {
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
        owedAlerts: jest.fn(async () => owed),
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
        expect(deps.applyResults).toHaveBeenCalledWith({ assetId: 1, results: mailResults, alertThreshold: 3 });
        expect(deps.finishRun.mock.calls[0][1].summary.domains['acme.com']).toMatchObject({ takeover: 'error', mail: 'ok' });
    });

    test('the threshold is handed to the store, which decides what is owed', async () => {
        const { deps } = setup();
        await runReconChecks({}, deps);
        expect(deps.applyResults).toHaveBeenCalledWith(expect.objectContaining({ assetId: 1, alertThreshold: 3 }));
        const lowered = setup({ settings: { 'reconMonitor.notifyMinSeverity': 'MEDIUM' } });
        await runReconChecks({}, lowered.deps);
        expect(lowered.deps.applyResults).toHaveBeenCalledWith(expect.objectContaining({ alertThreshold: 2 }));
    });

    test('every owed alert is sent once and marked notified', async () => {
        const { deps } = setup({ owed: [check({ id: 1 }), check({ id: 5 })] });
        await runReconChecks({}, deps);
        expect(deps.notifyReconCheck.mock.calls.map(c => c[0].id)).toEqual([1, 5]);
        expect(deps.markNotified).toHaveBeenCalledWith(1, [{ channel: 'slack', ok: true }]);
        expect(deps.markNotified.mock.calls.map(c => c[0])).toEqual([1, 5]);
    });

    test('alerts owed from an earlier, interrupted run are still drained when nothing new was found', async () => {
        const { deps } = setup({ owed: [check({ id: 9 })] });
        const out = await runReconChecks({}, deps);
        expect(deps.notifyReconCheck).toHaveBeenCalledTimes(1);
        expect(out.status).toBe('ok');
    });

    test('a notifier that throws still marks the finding notified, and one failing finding does not stop the rest', async () => {
        const { deps } = setup({ owed: [check({ id: 1 }), check({ id: 2 }), check({ id: 3 })] });
        deps.notifyReconCheck.mockRejectedValueOnce(new Error('all channels down'));
        deps.markNotified.mockRejectedValueOnce(new Error('db blip')).mockResolvedValue();
        const out = await runReconChecks({}, deps);
        expect(deps.notifyReconCheck).toHaveBeenCalledTimes(3);
        expect(deps.markNotified.mock.calls.map(c => c[0])).toEqual([1, 2, 3]);
        expect(out.status).toBe('partial');
    });

    test('a resolver setting that cannot be used records a failed run with the reason instead of dying before it starts', async () => {
        const { deps } = setup();
        deps.resolverFromSettings.mockRejectedValue(new Error('Invalid IP address: dns.google'));
        const out = await runReconChecks({}, deps);
        expect(out).toMatchObject({ status: 'failed' });
        expect(out.errors[0]).toMatch(/dns\.google/);
        expect(deps.startRun).toHaveBeenCalled();
        expect(deps.finishRun.mock.calls[0][1]).toMatchObject({ status: 'failed', error: expect.stringMatching(/dns\.google/) });
        expect(deps.applyResults).not.toHaveBeenCalled();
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
