/**
 * Migration 017 adds the two columns the browser (Playwright) breach source
 * needs on breach_source_config: a non-secret recipe (config_json) and an
 * encrypted session-state escape hatch (storage_state_cipher).
 */
import { test, expect, beforeAll, afterAll } from '@jest/globals';
import {
    describeWithDatabase as describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
} from '../../helpers/postgres.js';

const { schema } = useSchema('breach_browser_migration');

const { queryAll } = await import('#app/infrastructure/db/pool.js');

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
});

afterAll(async () => {
    if (!hasDatabase) return;
    await tearDownSchema(schema);
});

describe('migration 017 — breach browser-source columns', () => {
    test('breach_source_config has config_json and storage_state_cipher', async () => {
        const rows = await queryAll(
            `SELECT column_name
               FROM information_schema.columns
              WHERE table_schema = @schema
                AND table_name = 'breach_source_config'`,
            { schema }
        );
        const columns = rows.map(r => r.column_name);
        expect(columns).toContain('config_json');
        expect(columns).toContain('storage_state_cipher');
    });
});
