/**
 * Investigations are rows: created queued, patched as they run, listed newest
 * first, soft-deleted, with follow-up questions kept beside them.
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

const { schema } = useSchema('darkweb_investigations');
const store = await import('#app/infrastructure/darkweb/investigationStore.js');

beforeAll(async () => { if (hasDatabase) await setUpSchema(schema); });
afterAll(async () => { if (hasDatabase) await tearDownSchema(schema); });
beforeEach(async () => { if (hasDatabase) await truncateAll(); });

describe('investigationStore', () => {
    test('creates a queued investigation and reads it back', async () => {
        const row = await store.create({ query: 'acme leak', preset: 'corporate', customInstructions: 'focus on HR data', createdBy: 'alice' });
        expect(row).toMatchObject({ query: 'acme leak', preset: 'corporate', custom_instructions: 'focus on HR data', status: 'queued', created_by: 'alice', results: [], pivots: [], followups: [] });
        expect(await store.get(row.id)).toMatchObject({ id: row.id, status: 'queued' });
    });

    test('update patches only the given columns, jsonb included', async () => {
        const { id } = await store.create({ query: 'q', preset: 'threat_intel' });
        await store.update(id, { status: 'running', started_at: new Date(), engine_stats: [{ engine: 'A', status: 'ok', results: 1, error: '' }] });
        const row = await store.update(id, { results: [{ url: 'http://x.onion/', title: 't', engine: 'A', hostLabel: null }] });
        expect(row.status).toBe('running');
        expect(row.engine_stats).toHaveLength(1);
        expect(row.results[0].url).toBe('http://x.onion/');
    });

    test('an unknown column is refused', async () => {
        const { id } = await store.create({ query: 'q', preset: 'threat_intel' });
        await expect(store.update(id, { deleted_at: new Date(), 'query; drop table x': 1 })).rejects.toThrow(/column/);
    });

    test('lists newest first, hides soft-deleted ones', async () => {
        const a = await store.create({ query: 'a', preset: 'threat_intel' });
        const b = await store.create({ query: 'b', preset: 'threat_intel' });
        await store.softDelete(a.id);
        expect((await store.list({ limit: 10 })).map(r => r.id)).toEqual([b.id]);
        expect(await store.get(a.id)).toBeNull();
    });

    test('follow-ups are appended in order', async () => {
        const { id } = await store.create({ query: 'q', preset: 'threat_intel' });
        await store.followup(id, 'who sells it?', 'The forum post names a seller.');
        const row = await store.followup(id, 'when?', 'Not in the sources.');
        expect(row.followups.map(f => f.question)).toEqual(['who sells it?', 'when?']);
        expect(row.followups[0]).toHaveProperty('askedAt');
    });
});
