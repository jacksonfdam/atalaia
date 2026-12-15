/**
 * Browser breach sources store the operator's own forum username and password
 * (encrypted, never returned), an optional non-secret recipe, and an optional
 * encrypted session-state escape hatch. Same discipline as the vendor key:
 * env precedence, masked hint, defensive decrypt.
 */
import { test, expect, beforeAll, afterAll, afterEach } from '@jest/globals';
import {
    describeWithDatabase as describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
    truncateAll,
} from '../../helpers/postgres.js';

process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const { schema } = useSchema('breach_source_config_browser');

const config = await import('#app/infrastructure/breach/breachSourceConfig.js');

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
});

afterAll(async () => {
    if (!hasDatabase) return;
    await tearDownSchema(schema);
});

afterEach(async () => {
    if (!hasDatabase) return;
    delete process.env.FOO_FORUM_USER;
    delete process.env.FOO_FORUM_PASSWORD;
    await truncateAll();
});

describe('breachSourceConfig — browser credentials', () => {
    test('stored credentials round-trip and never leak through describe', async () => {
        const password = 'p:ß“wörd"\\42'; // unicode, colon, quotes, backslash
        await config.saveBrowserCredentials('breachforums', { username: 'agent007', password }, 'tester');

        const creds = await config.resolveBrowserCredentials('breachforums');
        expect(creds).toEqual({ username: 'agent007', password });

        const described = await config.describeSource('breachforums');
        expect(described.hasCredentials).toBe(true);
        expect(described.credsEnvLocked).toBe(false);
        expect(JSON.stringify(described)).not.toContain(password);
        expect(JSON.stringify(described)).not.toContain('agent007'); // masked hint only
    });

    test('environment variables pin credentials and lock the write', async () => {
        process.env.FOO_FORUM_USER = 'envuser';
        process.env.FOO_FORUM_PASSWORD = 'envpass';

        expect(config.isCredsEnvLocked('foo')).toBe(true);
        expect(await config.resolveBrowserCredentials('foo')).toEqual({ username: 'envuser', password: 'envpass' });
        await expect(config.saveBrowserCredentials('foo', { username: 'x', password: 'y' })).rejects.toThrow();
    });

    test('recipe round-trips and is reported present', async () => {
        const recipe = { loginUrl: 'https://f/login', searchUrlTemplate: 'https://f/s?q={asset}', resultSelector: '.r' };
        await config.saveBrowserRecipe('playwright', recipe, 'tester');

        expect(await config.resolveBrowserRecipe('playwright')).toEqual(recipe);
        expect((await config.describeSource('playwright')).hasRecipe).toBe(true);
    });

    test('session state round-trips, is reported present, and never leaks', async () => {
        const state = JSON.stringify({ cookies: [{ name: 'sid', value: 'secret-cookie-xyz' }] });
        await config.saveStorageState('breachforums', state, 'tester');

        expect(await config.resolveStorageState('breachforums')).toEqual(state);
        const described = await config.describeSource('breachforums');
        expect(described.hasSession).toBe(true);
        expect(JSON.stringify(described)).not.toContain('secret-cookie-xyz');
    });
});
