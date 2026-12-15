import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const warn = jest.fn();
jest.unstable_mockModule('#app/infrastructure/logger.js', () => ({
    default: { warn, info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const resolveSourceSettings = jest.fn();
jest.unstable_mockModule('#app/infrastructure/breach/breachSourceConfig.js', () => ({
    resolveSourceSettings,
}));

const parseURL = jest.fn();
jest.unstable_mockModule('rss-parser', () => ({
    default: class {
        parseURL(url) {
            return parseURL(url);
        }
    },
}));

const { unconfiguredReason, fetch: fetchReddit, configuredSubreddits } = await import(
    '#app/infrastructure/breach/sources/reddit.js'
);

const ASSETS = [{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }];

beforeEach(() => {
    warn.mockReset();
    resolveSourceSettings.mockReset();
    parseURL.mockReset();
});

describe('reddit breach source', () => {
    test('reports unconfigured and collects nothing when no subreddits are set', async () => {
        resolveSourceSettings.mockResolvedValue(null);
        expect(await unconfiguredReason()).toMatch(/no subreddits/i);
        expect(await fetchReddit(ASSETS)).toEqual([]);
        expect(parseURL).not.toHaveBeenCalled();
    });

    test('trims and drops blank subreddit entries', async () => {
        resolveSourceSettings.mockResolvedValue({ subreddits: ['  netsec ', '', '  ', 'r/cybersecurity'] });
        expect(await configuredSubreddits()).toEqual(['netsec', 'r/cybersecurity']);
        expect(await unconfiguredReason()).toBeNull();
    });

    test('is ready once a subreddit is configured', async () => {
        resolveSourceSettings.mockResolvedValue({ subreddits: ['netsec'] });
        expect(await unconfiguredReason()).toBeNull();
    });

    test('emits only posts that match a monitored asset', async () => {
        resolveSourceSettings.mockResolvedValue({ subreddits: ['netsec'] });
        parseURL.mockResolvedValue({
            items: [
                { title: 'Dump includes alice@acme.com', contentSnippet: 'credentials', link: 'https://r/1' },
                { title: 'Unrelated news', contentSnippet: 'nothing here', link: 'https://r/2' },
            ],
        });

        const items = await fetchReddit(ASSETS);
        expect(items).toHaveLength(1);
        expect(items[0].text).toContain('alice@acme.com');
        expect(items[0].ref).toBe('https://r/1');
    });

    test('returns nothing with no assets and never fetches', async () => {
        resolveSourceSettings.mockResolvedValue({ subreddits: ['netsec'] });
        expect(await fetchReddit([])).toEqual([]);
        expect(parseURL).not.toHaveBeenCalled();
    });

    test('a failed listing is skipped, not fatal', async () => {
        resolveSourceSettings.mockResolvedValue({ subreddits: ['netsec', 'cybersecurity'] });
        parseURL
            .mockRejectedValueOnce(new Error('network'))
            .mockResolvedValueOnce({
                items: [{ title: 'leak of alice@acme.com', link: 'https://r/ok' }],
            });

        const items = await fetchReddit(ASSETS);
        expect(items).toHaveLength(1);
        expect(warn).toHaveBeenCalled();
    });
});
