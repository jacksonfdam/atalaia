/**
 * The browser (forum) breach sources join the registry as a third kind. They
 * are collectable only when configured — credentials present, and for the
 * generic entry a complete recipe — and their fetch delegates to the Playwright
 * engine with the right recipe and credentials.
 */
import { jest, test, expect, describe, beforeEach } from '@jest/globals';

const overrides = new Map();
const creds = {};
const recipes = {};
const collectFromForum = jest.fn(async () => [{ text: 'x:leaked', ref: 'u', recordCount: 1 }]);

jest.unstable_mockModule('#app/infrastructure/breach/breachSourceState.js', () => ({
    listOverrides: async () => overrides,
    listRuns: async () => new Map(),
    setEnabled: async () => {},
    clearOverride: async () => {},
}));

jest.unstable_mockModule('#app/infrastructure/breach/breachSourceConfig.js', () => ({
    describeSource: async name => ({ name }),
    resolveBrowserCredentials: async name => creds[name] ?? null,
    resolveBrowserRecipe: async name => recipes[name] ?? null,
    resolveStorageState: async () => null,
    // vendor sources are left disabled in these tests, so their resolvers are unused
    resolveSourceKey: async () => ({ apiKey: null, baseUrl: null }),
}));

jest.unstable_mockModule('#app/infrastructure/breach/sources/browserCollector.js', () => ({
    collectFromForum,
}));

const { listSources, collectableSources } = await import(
    '#app/infrastructure/breach/breachSourceRegistry.js'
);

beforeEach(() => {
    overrides.clear();
    for (const k of Object.keys(creds)) delete creds[k];
    for (const k of Object.keys(recipes)) delete recipes[k];
    collectFromForum.mockClear();
});

describe('breachSourceRegistry — browser sources', () => {
    test('the four browser entries are listed, disabled by default', async () => {
        const all = await listSources();
        const browser = all.filter(s => s.kind === 'browser').map(s => s.name);
        expect(browser).toEqual(expect.arrayContaining(['breachforums', 'xss', 'exploit', 'playwright']));
        expect(all.find(s => s.name === 'breachforums').enabled).toBe(false);
    });

    test('collectable only when configured', async () => {
        for (const n of ['breachforums', 'xss', 'exploit', 'playwright']) overrides.set(n, { enabled: true });
        creds.breachforums = { username: 'a', password: 'b' };
        creds.playwright = { username: 'a', password: 'b' }; // creds but no recipe

        const names = (await collectableSources()).map(s => s.name);
        expect(names).toContain('breachforums');
        expect(names).not.toContain('xss'); // no credentials
        expect(names).not.toContain('playwright'); // credentials but no complete recipe
    });

    test('the generic entry is collectable once it has credentials and a complete recipe', async () => {
        overrides.set('playwright', { enabled: true });
        creds.playwright = { username: 'a', password: 'b' };
        recipes.playwright = {
            loginUrl: 'https://f/login',
            usernameSelector: '#u',
            passwordSelector: '#p',
            submitSelector: '#go',
            loggedInSelector: '#me',
            searchUrlTemplate: 'https://f/s?q={asset}',
            resultSelector: '.r',
        };
        const names = (await collectableSources()).map(s => s.name);
        expect(names).toContain('playwright');
    });

    test('fetch delegates to the engine with the preset recipe and credentials', async () => {
        overrides.set('breachforums', { enabled: true });
        creds.breachforums = { username: 'a', password: 'b' };

        const src = (await collectableSources()).find(s => s.name === 'breachforums');
        const items = await src.fetch([{ kind: 'DOMAIN', value: 'example.com' }]);

        expect(collectFromForum).toHaveBeenCalledTimes(1);
        const arg = collectFromForum.mock.calls[0][0];
        expect(arg.recipe.searchUrlTemplate).toContain('{asset}');
        expect(arg.credentials).toEqual({ username: 'a', password: 'b' });
        expect(items).toEqual([{ text: 'x:leaked', ref: 'u', recordCount: 1 }]);
    });
});
