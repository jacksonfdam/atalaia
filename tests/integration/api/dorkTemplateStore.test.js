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

    test('templatesForScan returns enabled rows least-recently-scanned first, nulls first', async () => {
        const a = await store.upsertTemplate({ ...base, externalId: 'a' });
        const b = await store.upsertTemplate({ ...base, externalId: 'b' });
        const c = await store.upsertTemplate({ ...base, externalId: 'c' });
        await store.setTemplateEnabled(c.id, false); // disabled is excluded
        await store.stampScanned([a.id]); // a now has the newest last_scanned_at
        const scan = await store.templatesForScan(10);
        const ids = scan.map(t => t.id);
        expect(ids).toEqual([b.id, a.id]); // b (null) before a (stamped); c excluded
    });

    test('stampScanned moves a template to the back of the scan order', async () => {
        const a = await store.upsertTemplate({ ...base, externalId: 'a' });
        const b = await store.upsertTemplate({ ...base, externalId: 'b' });
        await store.stampScanned([a.id]);
        await store.stampScanned([b.id]);
        const scan = await store.templatesForScan(10);
        expect(scan.map(t => t.id)).toEqual([a.id, b.id]); // a scanned before b
    });
});
