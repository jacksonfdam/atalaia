import { jest } from '@jest/globals';

jest.unstable_mockModule('#app/infrastructure/recon/searchProviderState.js', () => ({
    listOverrides: jest.fn(async () => new Map()),
    setEnabled: jest.fn(),
}));
const keys = { certspotter: null, shodan: null };
jest.unstable_mockModule('#app/infrastructure/recon/searchProviderConfig.js', () => ({
    resolveProviderKey: jest.fn(async name => ({ apiKey: keys[name] ?? null, baseUrl: null })),
    describeProvider: jest.fn(async name => ({ hasKey: Boolean(keys[name]), hint: keys[name] ? '…' + keys[name].slice(-4) : null, envLocked: false })),
    saveProviderConfig: jest.fn(),
    isEnvLocked: jest.fn(() => false),
}));

const registry = await import('#app/infrastructure/recon/surfaceSourceRegistry.js');

describe('surface source registry', () => {
    test('every source reports only kinds the surface knows, and both new sources are listed and off by default', async () => {
        const sources = await registry.listSurfaceSources();
        for (const source of sources) for (const kind of source.kinds) expect(registry.SURFACE_KINDS).toContain(kind);
        for (const name of ['certspotter', 'rdap']) {
            const source = sources.find(s => s.name === name);
            expect(source).toBeDefined();
            expect(source.defaultEnabled).toBe(false);
            expect(source.enabled).toBe(false);
        }
    });

    test('certspotter takes an optional key: it is collectable without one, and says so', async () => {
        const described = (await registry.describeSurfaceSources()).find(s => s.name === 'certspotter');
        expect(described).toMatchObject({ requiresKey: false, keyOptional: true, unconfiguredReason: null, hasKey: false });
        expect(registry.surfaceSourceTakesKey('certspotter')).toBe(true);
    });

    test('a keyless source takes no key, a required-key source does, and no description carries key material', async () => {
        expect(registry.surfaceSourceTakesKey('rdap')).toBe(false);
        expect(registry.surfaceSourceTakesKey('crtsh')).toBe(false);
        expect(registry.surfaceSourceTakesKey('shodan')).toBe(true);
        keys.certspotter = 'super-secret-key-1234';
        const all = await registry.describeSurfaceSources();
        expect(JSON.stringify(all)).not.toContain('super-secret-key');
        expect(all.find(s => s.name === 'certspotter')).toMatchObject({ hasKey: true, keyHint: '…1234' });
        keys.certspotter = null;
    });

    test('sources are ordered so crt.sh reports an item before Cert Spotter does', async () => {
        const names = (await registry.listSurfaceSources()).map(s => s.name);
        expect(names.indexOf('crtsh')).toBeLessThan(names.indexOf('certspotter'));
    });

    test('the keyed Shodan source is listed before InternetDB, so the richer source owns a port both report', async () => {
        const names = (await registry.listSurfaceSources()).map(s => s.name);
        expect(names.indexOf('shodan')).toBeLessThan(names.indexOf('internetdb'));
    });

    test('wayback is listed last, off by default, accumulating, with archived kinds the surface knows', async () => {
        const sources = await registry.listSurfaceSources();
        const wayback = sources.find(s => s.name === 'wayback');
        expect(wayback).toMatchObject({ enabled: false, defaultEnabled: false, accumulates: true, requiresKey: false });
        for (const kind of wayback.kinds) expect(registry.SURFACE_KINDS).toContain(kind);
        expect(sources[sources.length - 1].name).toBe('wayback');
        expect(wayback.note).toMatch(/not been reviewed/i);
        expect(wayback.note).toMatch(/historical|archive/i);
    });
});
