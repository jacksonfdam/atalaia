/**
 * Each search-provider connector maps its provider's response shape onto the
 * common { url, title, snippet } result, and a malformed response yields no
 * results rather than throwing.
 */
import { jest } from '@jest/globals';

const requestJson = jest.fn();
jest.unstable_mockModule('#app/infrastructure/recon/providers/searchHttp.js', () => ({ requestJson }));

const { resolveProviderKey } = { resolveProviderKey: jest.fn() };
jest.unstable_mockModule('#app/infrastructure/recon/searchProviderConfig.js', () => ({
    resolveProviderKey,
}));

const { describe, test, expect, beforeEach } = await import('@jest/globals');
const serpApi = await import('#app/infrastructure/recon/providers/serpApi.js');
const googleCse = await import('#app/infrastructure/recon/providers/googleCse.js');
const bing = await import('#app/infrastructure/recon/providers/bing.js');

beforeEach(() => {
    requestJson.mockReset();
    resolveProviderKey.mockReset();
    resolveProviderKey.mockResolvedValue({ apiKey: 'k', baseUrl: 'cx-123' });
});

describe('search provider connectors', () => {
    test('SerpAPI maps organic_results to common results', async () => {
        requestJson.mockResolvedValue({
            organic_results: [{ link: 'https://ex.com/a', title: 'A', snippet: 'sa' }],
        });
        const { results } = await serpApi.search('site:ex.com x', { limit: 5 });
        expect(results).toEqual([{ url: 'https://ex.com/a', title: 'A', snippet: 'sa' }]);
    });

    test('Google CSE maps items to common results', async () => {
        requestJson.mockResolvedValue({
            items: [{ link: 'https://ex.com/b', title: 'B', snippet: 'sb' }],
        });
        const { results } = await googleCse.search('site:ex.com x', { limit: 5 });
        expect(results).toEqual([{ url: 'https://ex.com/b', title: 'B', snippet: 'sb' }]);
    });

    test('Bing maps webPages.value to common results', async () => {
        requestJson.mockResolvedValue({
            webPages: { value: [{ url: 'https://ex.com/c', name: 'C', snippet: 'sc' }] },
        });
        const { results } = await bing.search('site:ex.com x', { limit: 5 });
        expect(results).toEqual([{ url: 'https://ex.com/c', title: 'C', snippet: 'sc' }]);
    });

    test('a malformed response yields no results', async () => {
        requestJson.mockResolvedValue({ unexpected: true });
        expect((await serpApi.search('q', {})).results).toEqual([]);
        expect((await googleCse.search('q', {})).results).toEqual([]);
        expect((await bing.search('q', {})).results).toEqual([]);
    });

    test('an unconfigured provider returns no results without calling the API', async () => {
        resolveProviderKey.mockResolvedValue({ apiKey: null, baseUrl: null });
        expect((await serpApi.search('q', {})).results).toEqual([]);
        expect(requestJson).not.toHaveBeenCalled();
    });
});
