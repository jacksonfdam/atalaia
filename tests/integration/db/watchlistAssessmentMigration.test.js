/**
 * Migration 018 adds what term dorks, the recon opt-in and the model assessment
 * need: dork_templates.target, monitored_assets.recon_enabled, the per-unit scan
 * cursor, and assessment + notified_at on breach_incidents and dork_findings.
 */
import { test, expect, beforeAll, afterAll } from '@jest/globals';
import {
    describeWithDatabase as describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
} from '../../helpers/postgres.js';

const { schema } = useSchema('watchlist_assessment_migration');

const { queryAll, query } = await import('#app/infrastructure/db/pool.js');
const { upsertTemplate } = await import('#app/infrastructure/recon/dorkTemplateStore.js');
const { createAsset, deleteAsset } = await import('#app/infrastructure/breach/monitoredAssetStore.js');
const { loadCursor, stampUnits } = await import('#app/infrastructure/recon/dorkScanCursor.js');

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
});

afterAll(async () => {
    if (!hasDatabase) return;
    await tearDownSchema(schema);
});

async function columns(table) {
    const rows = await queryAll(
        `SELECT column_name, column_default, is_nullable
           FROM information_schema.columns
          WHERE table_schema = @schema AND table_name = @table`,
        { schema, table }
    );
    return new Map(rows.map(r => [r.column_name, r]));
}

describe('migration 018 — watchlist terms and AI assessment', () => {
    test('dork_templates.target defaults to domain and rejects anything else', async () => {
        const cols = await columns('dork_templates');
        expect(cols.get('target').column_default).toContain('domain');
        expect(cols.get('target').is_nullable).toBe('NO');
        await expect(
            query(
                `INSERT INTO dork_templates (source, external_id, dork, target) VALUES ('t', 'bad', 'x', 'other')`
            )
        ).rejects.toThrow();
    });

    test('monitored_assets.recon_enabled defaults to false', async () => {
        const cols = await columns('monitored_assets');
        expect(cols.get('recon_enabled').column_default).toBe('false');
        expect(cols.get('recon_enabled').is_nullable).toBe('NO');
    });

    test('breach_incidents and dork_findings carry assessment and notified_at', async () => {
        for (const table of ['breach_incidents', 'dork_findings']) {
            const cols = await columns(table);
            expect(cols.get('assessment')?.is_nullable).toBe('YES');
            expect(cols.get('notified_at')?.is_nullable).toBe('YES');
        }
    });

    test('dork_scan_cursor keys on template, asset and domain asset', async () => {
        const rows = await queryAll(
            `SELECT a.attname
               FROM pg_index i
               JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
              WHERE i.indrelid = (quote_ident(@schema) || '.dork_scan_cursor')::regclass
                AND i.indisprimary`,
            { schema }
        );
        expect(rows.map(r => r.attname).sort()).toEqual(['asset_id', 'domain_asset_id', 'template_id']);
    });

    test('the stores map the new fields', async () => {
        const template = await upsertTemplate({
            source: 'leak-sites',
            externalId: 'pastebin',
            category: 'OTHER',
            dork: 'site:pastebin.com {term}',
            target: 'term',
        });
        expect(template.target).toBe('term');

        const plain = await upsertTemplate({ source: 's', externalId: 'e', category: 'OTHER', dork: 'filetype:env' });
        expect(plain.target).toBe('domain');

        const asset = await createAsset({ kind: 'KEYWORD', value: 'acme-internal' });
        expect(asset.reconEnabled).toBe(false);
    });

    test('the scan cursor drops units whose asset or domain was deleted', async () => {
        const template = await upsertTemplate({
            source: 'leak-sites',
            externalId: 'own-domain-prune',
            category: 'OTHER',
            dork: 'site:{domain} {term}',
            target: 'term',
        });
        const term = await createAsset({ kind: 'KEYWORD', value: 'prune-term' });
        const gone = await createAsset({ kind: 'KEYWORD', value: 'prune-gone' });
        const domain = await createAsset({ kind: 'DOMAIN', value: 'prune.example' });
        const goneDomain = await createAsset({ kind: 'DOMAIN', value: 'gone.example' });

        await stampUnits([
            { templateId: template.id, assetId: term.id, domainAssetId: domain.id },
            { templateId: template.id, assetId: gone.id, domainAssetId: domain.id },
            { templateId: template.id, assetId: term.id, domainAssetId: goneDomain.id },
        ]);
        await deleteAsset(gone.id);
        await deleteAsset(goneDomain.id);
        await stampUnits([{ templateId: template.id, assetId: term.id, domainAssetId: domain.id }]);

        const mine = (await loadCursor()).filter(r => r.templateId === Number(template.id));
        expect(mine).toEqual([expect.objectContaining({ assetId: Number(term.id), domainAssetId: Number(domain.id) })]);
    });
});
