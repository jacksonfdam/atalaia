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
const { buildQuery } = await import('#app/application/reconQuery.js');
const { LEAK_SITES, DEFACEMENT_ARCHIVES } = await import('#app/infrastructure/recon/leakSites.js');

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

    test('imports the leak-site term templates, and every one builds a query', async () => {
        await importDorkCatalog();
        const terms = (await listTemplates()).filter(t => t.source === 'leak-sites');
        expect(terms.length).toBe(LEAK_SITES.length + 1);
        for (const t of terms) {
            expect(t.target).toBe('term');
            expect(t.category).toBe('LEAKED_DATA');
            const built = buildQuery(t, { domain: 'acme.com', term: 'x' });
            expect(built.skipped).toBe(false);
        }
        expect(terms.some(t => t.dork === 'site:{domain} {term}')).toBe(true);
    });

    test('imports one defacement domain template per archive, each building a query', async () => {
        await importDorkCatalog();
        const archives = (await listTemplates()).filter(t => t.source === 'defacement');
        expect(archives.map(t => t.externalId ?? t.external_id).sort()).toEqual([...DEFACEMENT_ARCHIVES].sort());
        for (const t of archives) expect(buildQuery(t, { domain: 'acme.com' }).query).toMatch(/"acme\.com"$/);
    });
});
