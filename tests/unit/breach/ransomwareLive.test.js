/**
 * ransomware.live as a breach source: it asks the free API about each owned or
 * third-party domain and each opted-in keyword, keeps the listings that really
 * name the asset, and never lets one failed query sink the run.
 */
import { jest } from '@jest/globals';

const requestJson = jest.fn();
const resolveSourceKey = jest.fn(async () => ({ apiKey: null, baseUrl: null }));
jest.unstable_mockModule('#app/infrastructure/breach/sources/vendorClient.js', () => ({ requestJson }));
jest.unstable_mockModule('#app/infrastructure/breach/breachSourceConfig.js', () => ({ resolveSourceKey }));

const { test, expect, describe, beforeEach } = await import('@jest/globals');
const source = await import('#app/infrastructure/breach/sources/ransomwareLive.js');

const DOMAIN = { id: 1, kind: 'DOMAIN', value: 'acme.com' };
const KEYWORD_ON = { id: 2, kind: 'KEYWORD', value: 'acme', reconEnabled: true };
const KEYWORD_OFF = { id: 3, kind: 'KEYWORD', value: 'secret-project', reconEnabled: false };
const EMAIL = { id: 4, kind: 'EMAIL', value: 'a@acme.com' };

beforeEach(() => {
    requestJson.mockReset();
    resolveSourceKey.mockResolvedValue({ apiKey: null, baseUrl: null });
});

describe('ransomwareLive', () => {
    test('needs no key to be configured', async () => {
        expect(await source.unconfiguredReason()).toBeNull();
    });

    test('queries domains and opted-in keywords only', async () => {
        requestJson.mockResolvedValue([]);
        await source.fetch([DOMAIN, KEYWORD_ON, KEYWORD_OFF, EMAIL]);
        const urls = requestJson.mock.calls.map(c => c[1]);
        expect(urls).toEqual([
            'https://api.ransomware.live/v2/searchvictims/acme.com',
            'https://api.ransomware.live/v2/searchvictims/acme',
        ]);
    });

    test('keeps the listings that name the asset, as ransomware items', async () => {
        requestJson.mockResolvedValue([
            { post_title: 'ACME Corp', group_name: 'LockBit3', website: 'acme.com', post_url: 'http://x.onion/a' },
            { post_title: 'Acmeville Bakery', group_name: 'Play', website: 'acmeville.com' },
        ]);
        const items = await source.fetch([DOMAIN]);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ signal: 'ransomware_listing', incidentKey: 'ransomware:lockbit3:acme.com' });
    });

    test('a failed query yields nothing for that asset and does not throw', async () => {
        requestJson.mockRejectedValueOnce(new Error('ransomwarelive responded 429'));
        requestJson.mockResolvedValueOnce([{ post_title: 'ACME Corp', group_name: 'Akira', website: null }]);
        const items = await source.fetch([DOMAIN, KEYWORD_ON]);
        expect(items).toHaveLength(1);
        expect(items[0].incidentKey).toBe('ransomware:akira:acme corp');
    });

    test('a stored PRO key is sent as X-API-KEY to the PRO API', async () => {
        resolveSourceKey.mockResolvedValue({ apiKey: 'pro-key', baseUrl: null });
        requestJson.mockResolvedValue([]);
        await source.fetch([DOMAIN]);
        const [, url, options] = requestJson.mock.calls[0];
        expect(url.startsWith('https://api-pro.ransomware.live/')).toBe(true);
        expect(options.headers['X-API-KEY']).toBe('pro-key');
    });
});
