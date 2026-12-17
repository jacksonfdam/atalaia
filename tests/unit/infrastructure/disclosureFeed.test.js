import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

jest.unstable_mockModule('#app/infrastructure/logger.js', () => ({
    default: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { fetch: fetchFeed, candidateNames, unconfiguredReason } = await import('#app/infrastructure/breach/sources/disclosureFeed.js');
const { technologyOf } = await import('#app/application/vendorBreachAssets.js');
const { stackTokens } = await import('#app/application/reconStackRelevance.js');
const { evaluateExposure } = await import('#app/application/breachExposure.js');

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });
beforeEach(() => { globalThis.fetch = jest.fn(); });

const daysAgo = n => new Date(Date.now() - n * 86_400_000).toISOString();
const breach = (over = {}) => ({
    Name: 'Trello', Title: 'Trello', Domain: 'trello.com', BreachDate: '2024-01-10', AddedDate: daysAgo(5),
    PwnCount: 15_000_000, DataClasses: ['Email addresses', 'Names'], ...over,
});

describe('disclosure feed', () => {
    test('needs no key', () => {
        expect(unconfiguredReason()).toBeNull();
    });

    test('keeps recent breaches, drops old, fabricated and spam lists', async () => {
        globalThis.fetch.mockResolvedValue({
            ok: true,
            json: async () => [
                breach(),
                breach({ Name: 'Old', Title: 'Old', Domain: 'old.com', AddedDate: daysAgo(400) }),
                breach({ Name: 'Fake', Domain: 'fake.com', IsFabricated: true }),
                breach({ Name: 'Spam', Domain: 'spam.com', IsSpamList: true }),
            ],
        });
        const items = await fetchFeed();
        expect(items).toHaveLength(1);
        expect(items[0].text).toContain('Trello (trello.com)');
        expect(items[0].recordCount).toBe(15_000_000);
        expect(globalThis.fetch.mock.calls[0][0]).toBe('https://haveibeenpwned.com/api/v3/breaches');
    });

    test('a failing feed throws, so the cycle reports it instead of reading it as clean', async () => {
        globalThis.fetch.mockResolvedValue({ ok: false, status: 503 });
        await expect(fetchFeed()).rejects.toThrow(/503/);
    });

    test('names a service by its title and domain labels, minus generic and short ones', () => {
        expect(candidateNames({ Name: 'Dropbox', Title: 'Dropbox', Domain: 'dropbox.com' })).toEqual(['dropbox']);
        expect(candidateNames({ Name: 'Acme', Title: 'Acme Corp', Domain: 'app.acme.io' })).toEqual(['acme', 'acmecorp']);
        expect(candidateNames({ Name: 'Abc', Domain: 'www.abc.com' })).toEqual([]);
    });
});

describe('stack relevance of a disclosure', () => {
    const profile = (...signals) => ({ filtered: true, tokens: stackTokens(signals) });
    const item = { text: 'Trello (trello.com) — breached', candidates: ['trello'] };

    test('a service in the stack is picked out, one that is not is ignored', () => {
        expect(technologyOf(item, profile('trello', 'react'))).toBe('trello');
        expect(technologyOf(item, profile('react'))).toBeNull();
    });

    test('whole names only: a breach at "docker" is not read out of "dockerode"', () => {
        expect(technologyOf({ candidates: ['docker'] }, profile('dockerode'))).toBeNull();
    });

    test('with no stack data nothing is claimed', () => {
        expect(technologyOf(item, { filtered: false, tokens: new Set() })).toBeNull();
    });

    test('a TECHNOLOGY asset matches the disclosure as a low-severity vendor mention, and not other text', () => {
        const asset = { id: 1, kind: 'TECHNOLOGY', value: 'trello' };
        const findings = evaluateExposure([asset], [{ ...item, recordCount: 15_000_000 }, { text: 'unrelated trellos' }], { sourceName: 'disclosurefeed' });
        expect(findings).toHaveLength(1);
        expect(findings[0].verdict).toBe('match');
        // LOW as a keyword-like mention, nudged one step by the record count.
        expect(findings[0].severity).toBe('MEDIUM');
    });
});
