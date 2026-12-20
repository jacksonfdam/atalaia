import { jest } from '@jest/globals';

/** The runner sends owed alerts through the real use case unless told otherwise. */

const sendSurfaceAlerts = jest.fn(async () => ({ sent: 0, failed: 0 }));
jest.unstable_mockModule('#app/application/sendSurfaceAlerts.js', () => ({ sendSurfaceAlerts }));
const { runSurfaceScan } = await import('#app/application/runSurfaceScan.js');

test('the default alert sender is sendSurfaceAlerts', async () => {
    const owned = { id: 1, kind: 'DOMAIN', value: 'acme.com', ownership: 'owned' };
    const source = { name: 'crtsh', kinds: ['subdomain'], collect: async () => [] };
    await runSurfaceScan({}, {
        getSetting: async () => true,
        enabledAssets: async () => [owned],
        startRun: async () => ({ id: 1 }),
        finishRun: async () => ({}),
        reconcileSurface: async () => ({ added: [], removed: [], seen: 0 }),
        collectableSurfaceSources: async () => [source],
    });
    expect(sendSurfaceAlerts).toHaveBeenCalledTimes(1);
    expect(sendSurfaceAlerts).toHaveBeenCalledWith({ runId: 1 });
});
