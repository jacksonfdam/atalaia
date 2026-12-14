/**
 * The dork finding store: a result snippet (which may carry a credential) is
 * encrypted at rest and only a masked hint is exposed; a re-sighting upserts on
 * (asset_id, template_id, url), bumping observed_at while leaving the operator's
 * status untouched — a RESOLVED finding does not reopen.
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

const { schema } = useSchema('dork_finding_store');
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const { query } = await import('#app/infrastructure/db/pool.js');
const store = await import('#app/infrastructure/recon/dorkFindingStore.js');

async function seedAsset() {
    const { rows } = await query(
        `INSERT INTO monitored_assets (kind, value) VALUES ('DOMAIN', 'ex.com') RETURNING id`
    );
    return rows[0].id;
}
async function seedTemplate() {
    const { rows } = await query(
        `INSERT INTO dork_templates (source, external_id, category, dork)
         VALUES ('t', 'e1', 'FILES_PASSWORDS', 'filetype:env') RETURNING id`
    );
    return rows[0].id;
}

function proto(assetId, templateId, over = {}) {
    return {
        assetId,
        assetValue: 'ex.com',
        templateId,
        category: 'FILES_PASSWORDS',
        provider: 'serpapi',
        url: 'https://ex.com/.env',
        title: 'env',
        snippet: 'DB_PASSWORD=hunter2',
        verdict: 'match',
        severity: 'CRITICAL',
        ...over,
    };
}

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

describe('dorkFindingStore', () => {
    test('encrypts the snippet at rest and exposes only a masked hint', async () => {
        const assetId = await seedAsset();
        const templateId = await seedTemplate();
        const { finding, inserted } = await store.upsertFinding(proto(assetId, templateId));

        expect(inserted).toBe(true);
        expect(JSON.stringify(finding)).not.toContain('hunter2');
        expect(finding.evidenceHint).not.toContain('hunter2');

        const { rows } = await query('SELECT evidence_cipher FROM dork_findings WHERE id = @id', { id: finding.id });
        expect(rows[0].evidence_cipher).not.toContain('hunter2');
        expect(await store.revealEvidence(finding.id)).toBe('DB_PASSWORD=hunter2');
    });

    test('the hint never leaks the tail of a short credential snippet', async () => {
        const assetId = await seedAsset();
        const templateId = await seedTemplate();
        const { finding } = await store.upsertFinding(proto(assetId, templateId, { snippet: 'root:toor' }));
        // A short secret's last 4 chars ARE the secret; the hint must not reveal them.
        expect(finding.evidenceHint).not.toContain('toor');
        expect(finding.evidenceHint).not.toContain('oor');
    });

    test('a re-sighting upserts: inserted=false, observed_at bumped, first_observed_at kept', async () => {
        const assetId = await seedAsset();
        const templateId = await seedTemplate();
        const first = await store.upsertFinding(proto(assetId, templateId));
        await new Promise(r => setTimeout(r, 10));
        const again = await store.upsertFinding(proto(assetId, templateId));

        expect(again.inserted).toBe(false);
        expect(new Date(again.finding.observedAt).getTime()).toBeGreaterThan(
            new Date(first.finding.observedAt).getTime()
        );
        expect(again.finding.firstObservedAt).toEqual(first.finding.firstObservedAt);
    });

    test('a RESOLVED finding reappearing stays RESOLVED and does not reopen', async () => {
        const assetId = await seedAsset();
        const templateId = await seedTemplate();
        const { finding } = await store.upsertFinding(proto(assetId, templateId));
        await store.setStatus(finding.id, 'RESOLVED');

        const again = await store.upsertFinding(proto(assetId, templateId));
        expect(again.finding.status).toBe('RESOLVED');
    });
});
