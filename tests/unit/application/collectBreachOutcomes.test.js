import { jest } from '@jest/globals';

/**
 * What a collection run is allowed to say about each breach source.
 *
 * The distinction that matters to an operator is between a source that
 * answered with nothing (EMPTY) and one that never answered at all (failed,
 * with the reason). Before this, both looked the same: no findings.
 */

const collectableSources = jest.fn();
jest.unstable_mockModule('#app/infrastructure/breach/breachSourceRegistry.js', () => ({ collectableSources }));
const enabledAssets = jest.fn(async () => [{ id: 1, kind: 'domain', value: 'acme.test' }]);
// The module's whole surface: a partial ESM mock fails to load as soon as
// anything collectBreachData imports asks for another of its exports.
jest.unstable_mockModule('#app/infrastructure/breach/monitoredAssetStore.js', () => ({
    enabledAssets,
    listAssets: jest.fn(async () => []),
    isReconTermKind: jest.fn(() => false),
    reconTermAssets: jest.fn(async () => []),
    getAsset: jest.fn(async () => null),
    createAsset: jest.fn(),
    updateAsset: jest.fn(),
    deleteAsset: jest.fn(),
    findAssetAnyState: jest.fn(async () => null),
}));
const recordExposure = jest.fn(async () => ({ findings: [], incidents: [] }));
jest.unstable_mockModule('#app/application/recordExposure.js', () => ({ recordExposure }));
const recordRun = jest.fn(async () => {});
jest.unstable_mockModule('#app/infrastructure/breach/breachSourceState.js', () => ({ recordRun }));

const { collectBreachData } = await import('#app/application/collectBreachData.js');

function source(name, fetch) {
    return { name, tier: 'standard', fetch: jest.fn(fetch) };
}

const outcomes = () => Object.fromEntries(recordRun.mock.calls.map(([name, outcome]) => [name, outcome]));

beforeEach(() => {
    recordRun.mockReset().mockResolvedValue(undefined);
    recordExposure.mockClear();
});

describe('collectBreachData — per-source run outcomes', () => {
    test('a source that answered with items reads ok, with the count', async () => {
        collectableSources.mockResolvedValue([source('ransomlook', async () => [{ title: 'a' }, { title: 'b' }])]);
        await collectBreachData();
        expect(outcomes().ransomlook).toEqual({ state: 'ok', items: 2, error: null });
    });

    test('a source that answered with zero items reads EMPTY, not ok', async () => {
        collectableSources.mockResolvedValue([source('ransomwarefeeds', async () => [])]);
        await collectBreachData();
        expect(outcomes().ransomwarefeeds).toEqual({ state: 'EMPTY', items: 0, error: null });
    });

    test('a source that throws reads failed, with its reason', async () => {
        collectableSources.mockResolvedValue([
            source('darkwebsearch', async () => {
                throw new Error('every onion engine was unreachable over Tor');
            }),
        ]);
        await collectBreachData();
        expect(outcomes().darkwebsearch).toEqual({
            state: 'failed',
            items: 0,
            error: 'every onion engine was unreachable over Tor',
        });
    });

    test('each source gets its own outcome; one failure never hides the others', async () => {
        collectableSources.mockResolvedValue([
            source('ransomlook', async () => [{ title: 'a' }]),
            source('ransomwarefeeds', async () => []),
            source('ransomwareleaksites', async () => {
                throw new Error('Tor proxy refused the connection');
            }),
        ]);
        const result = await collectBreachData();
        expect(result.items).toBe(1);
        expect(Object.keys(outcomes()).sort()).toEqual(['ransomlook', 'ransomwarefeeds', 'ransomwareleaksites']);
        expect(outcomes().ransomwareleaksites.state).toBe('failed');
    });

    test('a failure to record an outcome never takes the cycle down', async () => {
        recordRun.mockRejectedValue(new Error('relation "breach_source_runs" does not exist'));
        collectableSources.mockResolvedValue([source('ransomlook', async () => [{ title: 'a' }])]);
        await expect(collectBreachData()).resolves.toMatchObject({ items: 1 });
    });

    test('a skipped cycle (no assets) records nothing, so the last real run stays visible', async () => {
        enabledAssets.mockResolvedValueOnce([]);
        collectableSources.mockResolvedValue([source('ransomlook', async () => [])]);
        await collectBreachData();
        expect(recordRun).not.toHaveBeenCalled();
    });
});
