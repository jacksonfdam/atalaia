/**
 * Importing the bundled dork catalog is idempotent: running it twice leaves the
 * template count equal to the seed length (upsert by source/external_id).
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

const { schema } = useSchema('import_dork_catalog');

const { importDorkCatalog } = await import('#app/application/importDorkCatalog.js');
const { loadSeed } = await import('#app/infrastructure/recon/dorkCatalog.js');
const { listTemplates } = await import('#app/infrastructure/recon/dorkTemplateStore.js');

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
});
afterAll(async () => {
    if (!hasDatabase) return;
    await tearDownSchema(schema);
});
beforeEach(async () => {
    if (!hasDatabase) return;
    await truncateAll();
});

describe('importDorkCatalog', () => {
    test('the seed is non-empty and every entry carries the fields the store needs', () => {
        const seed = loadSeed();
        expect(seed.length).toBeGreaterThan(0);
        for (const entry of seed) {
            expect(entry.source).toBeTruthy();
            expect(entry.externalId).toBeTruthy();
            expect(entry.dork).toBeTruthy();
            expect(entry.category).toBeTruthy();
        }
    });

    test('is idempotent: importing twice yields one row per seed entry', async () => {
        const seedLen = loadSeed().length;
        const first = await importDorkCatalog();
        expect(first.imported).toBe(seedLen);
        await importDorkCatalog();
        const all = await listTemplates();
        expect(all).toHaveLength(seedLen);
    });
});
