/**
 * The search-provider registry and config: encrypted keys that never return in
 * the clear, env precedence, and the collectable gate (enabled AND configured)
 * that decides whether active scanning can run.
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

const { schema } = useSchema('search_provider_registry');
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const config = await import('#app/infrastructure/recon/searchProviderConfig.js');
const registry = await import('#app/infrastructure/recon/searchProviderRegistry.js');

const ENV = ['SERPAPI_API_KEY'];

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
    for (const k of ENV) delete process.env[k];
});

describe('search provider registry', () => {
    test('lists the three providers, all disabled by default', async () => {
        const providers = await registry.listProviders();
        const names = providers.map(p => p.name).sort();
        expect(names).toEqual(['bing', 'googlecse', 'serpapi']);
        expect(providers.every(p => p.enabled === false)).toBe(true);
    });

    test('a stored key is masked, never returned in the clear', async () => {
        await config.saveProviderConfig('serpapi', { apiKey: 'super-secret-key' });
        const described = await config.describeProvider('serpapi');
        expect(described.hasKey).toBe(true);
        expect(described.hint).not.toContain('super-secret-key');
        expect(JSON.stringify(described)).not.toContain('super-secret-key');
    });

    test('collectableProviders needs both enabled and configured', async () => {
        await registry.setProviderEnabled('serpapi', true);
        expect((await registry.collectableProviders()).map(p => p.name)).not.toContain('serpapi');
        await config.saveProviderConfig('serpapi', { apiKey: 'k' });
        expect((await registry.collectableProviders()).map(p => p.name)).toContain('serpapi');
    });

    test('an env-pinned key locks the field and refuses a write', async () => {
        process.env.SERPAPI_API_KEY = 'env-key';
        expect(config.isEnvLocked('serpapi')).toBe(true);
        const described = await config.describeProvider('serpapi');
        expect(described.hasKey).toBe(true);
        expect(described.editable).toBe(false);
        await expect(config.saveProviderConfig('serpapi', { apiKey: 'other' })).rejects.toThrow();
    });
});
