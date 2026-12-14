import { requestJson } from './searchHttp.js';
import { toResults } from './resultMap.js';
import { resolveProviderKey } from '../searchProviderConfig.js';

/**
 * SerpAPI connector — a high-fidelity provider that proxies real Google, so
 * dork operators run intact. Endpoint and fields confirmed at enablement; the
 * mapping is defensive, so an unexpected shape yields fewer results, never a crash.
 */
const NAME = 'serpapi';
const DEFAULT_BASE = 'https://serpapi.com/search.json';

export async function search(query, { limit = 10 } = {}) {
    const { apiKey } = await resolveProviderKey(NAME);
    if (!apiKey) return { results: [] };

    const url = `${DEFAULT_BASE}?engine=google&q=${encodeURIComponent(query)}&num=${limit}&api_key=${encodeURIComponent(apiKey)}`;
    const data = await requestJson(NAME, url);
    return { results: toResults(data?.organic_results, r => ({ url: r.link, title: r.title, snippet: r.snippet })) };
}
