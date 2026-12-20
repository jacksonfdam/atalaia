import { jest } from '@jest/globals';
import { runSurfaceScan } from '#app/application/runSurfaceScan.js';
import { SourceRateLimited } from '#app/infrastructure/recon/surface/sourceErrors.js';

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

describe('runSurfaceScan: redundant sources, unavailable data, rate limits', () => {
    const sub = (value, details = {}) => ({ kind: 'subdomain', value, details });
    const source = (name, kinds, collect) => ({ name, kinds, collect: jest.fn(collect) });

    test('items from a healthy source are upserted even when another source of the same kind failed, but removal is withheld', async () => {
        const good = source('crtsh', ['subdomain'], async () => [sub('a.acme.com')]);
        const bad = source('certspotter', ['subdomain'], async () => { throw new Error('down'); });
        const d = deps({ collectableSurfaceSources: jest.fn(async () => [good, bad]) });
        const result = await runSurfaceScan({}, d);
        const call = d.reconcileSurface.mock.calls[0][0];
        expect(call.items.map(i => i.value)).toEqual(['a.acme.com']);
        expect(call.kinds).toEqual([]);
        expect(result.status).toBe('partial');
    });

    test('a kind every reporting source answered is reconciled', async () => {
        const a = source('crtsh', ['subdomain'], async () => [sub('a.acme.com')]);
        const b = source('certspotter', ['subdomain'], async () => [sub('b.acme.com')]);
        const d = deps({ collectableSurfaceSources: jest.fn(async () => [a, b]) });
        await runSurfaceScan({}, d);
        const call = d.reconcileSurface.mock.calls[0][0];
        expect(call.kinds).toEqual(['subdomain']);
        expect(call.items.map(i => i.value)).toEqual(['a.acme.com', 'b.acme.com']);
    });

    test('the first source to report an item owns it; details are never merged', async () => {
        const a = source('crtsh', ['subdomain'], async () => [sub('x.acme.com', { from: 'a' })]);
        const b = source('certspotter', ['subdomain'], async () => [sub('x.acme.com', { other: 'b' })]);
        const d = deps({ collectableSurfaceSources: jest.fn(async () => [a, b]) });
        await runSurfaceScan({}, d);
        const items = d.reconcileSurface.mock.calls[0][0].items;
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ source: 'crtsh', details: { from: 'a' } });
    });

    test('an unavailable kind is not reconciled, is not an error, and is listed on the run', async () => {
        const rdap = source('rdap', ['registrar', 'nameserver', 'status', 'expiry'], async () => ({
            items: [{ kind: 'registrar', value: 'Acme Registrar', details: {} }],
            unavailable: { nameserver: 'no RDAP server for .com', expiry: 'no expiration event' },
        }));
        const d = deps({ collectableSurfaceSources: jest.fn(async () => [rdap]) });
        const result = await runSurfaceScan({}, d);
        const call = d.reconcileSurface.mock.calls[0][0];
        expect(call.kinds).toEqual(['registrar', 'status']);
        expect(result.status).toBe('ok');
        const summary = d.finishRun.mock.calls[0][1].summary;
        expect(summary.unavailable).toEqual([
            { domain: 'acme.com', source: 'rdap', kind: 'nameserver', reason: 'no RDAP server for .com' },
            { domain: 'acme.com', source: 'rdap', kind: 'expiry', reason: 'no expiration event' },
        ]);
        expect(d.finishRun.mock.calls[0][1].error).toBeNull();
    });

    test('a rate-limited source is not asked again for the remaining domains and the run is partial', async () => {
        const second = { id: 4, kind: 'DOMAIN', value: 'acme.org', ownership: 'owned' };
        const ok = source('crtsh', ['subdomain'], async () => [sub('a.acme.com')]);
        const limited = source('certspotter', ['subdomain'], async () => { throw new SourceRateLimited('slow down', { retryAfterSeconds: 60 }); });
        const d = deps({
            enabledAssets: jest.fn(async () => [owned, second]),
            collectableSurfaceSources: jest.fn(async () => [ok, limited]),
        });
        const result = await runSurfaceScan({}, d);
        expect(limited.collect).toHaveBeenCalledTimes(1);
        expect(ok.collect).toHaveBeenCalledTimes(2);
        expect(result.status).toBe('partial');
        expect(d.reconcileSurface.mock.calls.every(c => !c[0].kinds.includes('subdomain'))).toBe(true);
    });

    test('owed alerts are sent after the run, and a failure there never fails it', async () => {
        const d = deps({
            collectableSurfaceSources: jest.fn(async () => [ct]),
            sendSurfaceAlerts: jest.fn(async () => { throw new Error('notifier down'); }),
        });
        const result = await runSurfaceScan({}, d);
        expect(result.status).toBe('ok');
        expect(d.sendSurfaceAlerts).toHaveBeenCalledTimes(1);
    });
});

describe('runSurfaceScan: accumulating sources', () => {
    const host = (value) => ({ kind: 'archived_host', value, details: { firstCaptured: '2019-01-01' } });
    const archive = (collect) => ({ name: 'wayback', kinds: ['archived_host', 'archived_url'], accumulates: true, collect: jest.fn(collect) });
    const live = { name: 'crtsh', kinds: ['subdomain'], collect: jest.fn(async () => [{ kind: 'subdomain', value: 'a.acme.com', details: {} }]) };

    test('its items are upserted and its kinds are never reconciled for removal', async () => {
        const d = deps({ collectableSurfaceSources: jest.fn(async () => [live, archive(async () => [host('old.acme.com')])]) });
        await runSurfaceScan({}, d);
        const call = d.reconcileSurface.mock.calls[0][0];
        expect(call.items.map(i => i.value)).toEqual(['a.acme.com', 'old.acme.com']);
        expect(call.kinds).toEqual(['subdomain']);
    });

    test('even when it answered with nothing, or failed, sibling kinds still reconcile normally', async () => {
        for (const collect of [async () => [], async () => { throw new Error('down'); }]) {
            const d = deps({ collectableSurfaceSources: jest.fn(async () => [live, archive(collect)]) });
            await runSurfaceScan({}, d);
            expect(d.reconcileSurface.mock.calls[0][0].kinds).toEqual(['subdomain']);
        }
    });

    test('archived additions are counted apart from live ones', async () => {
        const d = deps({
            collectableSurfaceSources: jest.fn(async () => [live, archive(async () => [host('old.acme.com')])]),
            reconcileSurface: jest.fn(async ({ items }) => ({ added: items, removed: [], seen: items.length })),
        });
        await runSurfaceScan({}, d);
        const summary = d.finishRun.mock.calls[0][1].summary;
        expect(summary).toMatchObject({ added: 1, archivedAdded: 1 });
    });

    test('truncation is listed on the run with domain, source and what was cut', async () => {
        const d = deps({ collectableSurfaceSources: jest.fn(async () => [archive(async () => ({ items: [host('old.acme.com')], truncated: ['captures', 'urls'] }))]) });
        await runSurfaceScan({}, d);
        expect(d.finishRun.mock.calls[0][1].summary.truncated).toEqual([
            { domain: 'acme.com', source: 'wayback', what: 'captures' },
            { domain: 'acme.com', source: 'wayback', what: 'urls' },
        ]);
        expect(d.finishRun.mock.calls[0][1].status).toBe('ok');
    });

    test('a rate-limited accumulating source is not asked again for later domains', async () => {
        const second = { id: 4, kind: 'DOMAIN', value: 'acme.org', ownership: 'owned' };
        const limited = archive(async () => { throw new SourceRateLimited('slow', { retryAfterSeconds: 5 }); });
        const d = deps({ enabledAssets: jest.fn(async () => [owned, second]), collectableSurfaceSources: jest.fn(async () => [live, limited]) });
        const result = await runSurfaceScan({}, d);
        expect(limited.collect).toHaveBeenCalledTimes(1);
        expect(result.status).toBe('partial');
    });
});
