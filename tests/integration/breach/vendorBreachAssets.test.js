/**
 * A disclosure that names a service in the stack becomes a TECHNOLOGY asset, once,
 * and an asset the operator removed is never brought back.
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

const { schema } = useSchema('vendor_breach_assets');

const { stackTechnologyAssets } = await import('#app/application/vendorBreachAssets.js');
const { stackTokens } = await import('#app/application/reconStackRelevance.js');
const { listAssets, deleteAsset } = await import('#app/infrastructure/breach/monitoredAssetStore.js');

const profile = { filtered: true, tokens: stackTokens(['trello', 'react']) };
const items = [
    { text: 'Trello breached', candidates: ['trello'] },
    { text: 'Elsewhere breached', candidates: ['elsewhere'] },
];

beforeAll(async () => { if (hasDatabase) await setUpSchema(schema); });
afterAll(async () => { if (hasDatabase) await tearDownSchema(schema); });
beforeEach(async () => { if (hasDatabase) await truncateAll(); });

describe('stack technology assets', () => {
    test('creates one asset per stack service named by a disclosure, labelled as from the stack', async () => {
        const created = await stackTechnologyAssets(items, profile);
        expect(created.map(a => `${a.kind}:${a.value}`)).toEqual(['TECHNOLOGY:trello']);
        expect(created[0].label).toBe('From your stack');
    });

    test('is idempotent: a second run adds nothing', async () => {
        await stackTechnologyAssets(items, profile);
        expect(await stackTechnologyAssets(items, profile)).toEqual([]);
        expect((await listAssets()).filter(a => a.kind === 'TECHNOLOGY')).toHaveLength(1);
    });

    test('an asset the operator removed is not revived', async () => {
        const [asset] = await stackTechnologyAssets(items, profile);
        await deleteAsset(asset.id);
        expect(await stackTechnologyAssets(items, profile)).toEqual([]);
        expect((await listAssets()).filter(a => a.kind === 'TECHNOLOGY')).toEqual([]);
    });

    test('with no stack data it creates nothing', async () => {
        expect(await stackTechnologyAssets(items, { filtered: false, tokens: new Set() })).toEqual([]);
    });
});
