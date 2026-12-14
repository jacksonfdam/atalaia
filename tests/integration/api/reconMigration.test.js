/**
 * The recon monitor migration creates its four tables with the columns the
 * stores rely on — the catalog, the findings (with encrypted evidence and the
 * re-sighting timestamps), and the per-provider config + state.
 */
const { test, expect, beforeAll, afterAll } = await import('@jest/globals');
const {
    describeWithDatabase: describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
} = await import('../../helpers/postgres.js');

const { schema } = useSchema('recon_migration');

const { query } = await import('#app/infrastructure/db/pool.js');

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
});

afterAll(async () => {
    if (!hasDatabase) return;
    await tearDownSchema(schema);
});

describe('recon monitor migration', () => {
    test('creates the four recon tables', async () => {
        const names = ['dork_templates', 'dork_findings', 'search_provider_config', 'search_provider_state'];
        for (const name of names) {
            const { rows } = await query('SELECT to_regclass(@name) AS reg', { name });
            expect(rows[0].reg).toBe(name);
        }
    });

    test('dork_templates carries the budget cursor and dork_findings the encrypted evidence', async () => {
        const { rows } = await query(
            `SELECT table_name, column_name FROM information_schema.columns
             WHERE table_schema = current_schema()
               AND (table_name = 'dork_templates' AND column_name = 'last_scanned_at'
                 OR table_name = 'dork_findings' AND column_name IN ('evidence_cipher', 'first_observed_at', 'observed_at'))`
        );
        const found = rows.map(r => `${r.table_name}.${r.column_name}`);
        expect(found).toContain('dork_templates.last_scanned_at');
        expect(found).toContain('dork_findings.evidence_cipher');
        expect(found).toContain('dork_findings.first_observed_at');
        expect(found).toContain('dork_findings.observed_at');
    });
});
