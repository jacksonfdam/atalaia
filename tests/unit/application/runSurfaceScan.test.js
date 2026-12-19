import { jest } from '@jest/globals';
import { runSurfaceScan } from '#app/application/runSurfaceScan.js';

/**
 * The surface collection: opt-in, owned domains only, sources in order with
 * what earlier ones found, and a failed source never read as a shrinking surface.
 */

const owned = { id: 1, kind: 'DOMAIN', value: 'acme.com', ownership: 'owned' };
const thirdParty = { id: 2, kind: 'DOMAIN', value: 'partner.com', ownership: 'third_party' };
const email = { id: 3, kind: 'EMAIL', value: 'a@acme.com', ownership: 'owned' };

function deps(over = {}) {
    return {
        getSetting: jest.fn(async () => true),
        enabledAssets: jest.fn(async () => [owned, thirdParty, email]),
        startRun: jest.fn(async () => ({ id: 9 })),
        finishRun: jest.fn(async () => ({})),
        reconcileSurface: jest.fn(async ({ items }) => ({ added: items, removed: [], seen: items.length })),
        collectableSurfaceSources: jest.fn(async () => []),
        ...over,
    };
}

const ct = { name: 'crtsh', kinds: ['subdomain', 'certificate'], collect: jest.fn(async () => [
    { kind: 'subdomain', value: 'vpn.acme.com', details: {} },
    { kind: 'subdomain', value: 'vpn.acme.com', details: {} },
    { kind: 'port', value: 'not-mine', details: {} },
]) };
const ports = { name: 'ports', kinds: ['port'], collect: jest.fn(async () => [{ kind: 'port', value: '1.2.3.4:443', details: {} }]) };

describe('runSurfaceScan', () => {
    test('does nothing while surface collection is off', async () => {
        const d = deps({ getSetting: jest.fn(async () => false) });
        expect(await runSurfaceScan({}, d)).toEqual({ skipped: 'surface collection is off' });
        expect(d.startRun).not.toHaveBeenCalled();
    });

    test('collects owned domains only, dedupes, keeps each source to its kinds, and passes what earlier sources found', async () => {
        const d = deps({ collectableSurfaceSources: jest.fn(async () => [ct, ports]) });
        const result = await runSurfaceScan({}, d);
        expect(result).toMatchObject({ runId: 9, status: 'ok', domains: 1 });
        expect(d.reconcileSurface).toHaveBeenCalledTimes(1);
        const call = d.reconcileSurface.mock.calls[0][0];
        expect(call).toMatchObject({ assetId: 1, runId: 9, kinds: ['subdomain', 'certificate', 'port'] });
        expect(call.items.map(i => `${i.source}:${i.value}`)).toEqual(['crtsh:vpn.acme.com', 'ports:1.2.3.4:443']);
        expect(ports.collect.mock.calls[0][1].known.map(i => i.value)).toEqual(['vpn.acme.com']);
        expect(d.finishRun).toHaveBeenCalledWith(9, expect.objectContaining({ status: 'ok' }));
    });

    test('a failed source leaves its kinds unreconciled and the run partial', async () => {
        const broken = { name: 'ports', kinds: ['port'], collect: jest.fn(async () => { throw new Error('rate limited'); }) };
        const d = deps({ collectableSurfaceSources: jest.fn(async () => [ct, broken]) });
        const result = await runSurfaceScan({}, d);
        expect(result.status).toBe('partial');
        expect(d.reconcileSurface.mock.calls[0][0].kinds).toEqual(['subdomain', 'certificate']);
        expect(d.finishRun).toHaveBeenCalledWith(9, expect.objectContaining({ status: 'partial', error: expect.stringContaining('rate limited') }));
    });

    test('every source failing reconciles nothing and fails the run', async () => {
        const broken = { name: 'crtsh', kinds: ['subdomain'], collect: jest.fn(async () => { throw new Error('down'); }) };
        const d = deps({ collectableSurfaceSources: jest.fn(async () => [broken]) });
        expect((await runSurfaceScan({}, d)).status).toBe('failed');
        expect(d.reconcileSurface).not.toHaveBeenCalled();
    });

    test('no source or no owned domain: no run is recorded', async () => {
        const d = deps();
        expect((await runSurfaceScan({}, d)).skipped).toBe('nothing to do');
        expect(d.startRun).not.toHaveBeenCalled();
    });
});
