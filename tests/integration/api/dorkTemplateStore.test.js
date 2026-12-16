/**
 * The dork template store: idempotent upsert by (source, external_id) that never
 * resurrects an operator-disabled template, and the least-recently-scanned
 * ordering the active-scan budget cursor walks.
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

const { schema } = useSchema('dork_template_store');

const store = await import('#app/infrastructure/recon/dorkTemplateStore.js');

const base = { source: 'ghdb', category: 'FILES_PASSWORDS', title: 'Exposed env', dork: 'filetype:env DB_PASSWORD' };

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

describe('dorkTemplateStore', () => {
    test('upsert by (source, external_id) is idempotent and takes the latest fields', async () => {
        await store.upsertTemplate({ ...base, externalId: '1' });
        await store.upsertTemplate({ ...base, externalId: '1', title: 'Renamed' });
        const all = await store.listTemplates();
        expect(all).toHaveLength(1);
        expect(all[0].title).toBe('Renamed');
    });

    test('upsert does not flip an operator-disabled template back on', async () => {
        const t = await store.upsertTemplate({ ...base, externalId: '1' });
        await store.setTemplateEnabled(t.id, false);
        await store.upsertTemplate({ ...base, externalId: '1', title: 'Again' });
        const [again] = await store.listTemplates();
        expect(again.enabled).toBe(false);
    });
});
