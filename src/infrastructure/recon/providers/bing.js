import { requestJson } from './searchHttp.js';
import { toResults } from './resultMap.js';
import { resolveProviderKey } from '../searchProviderConfig.js';

/**
 * Bing Web Search connector — medium fidelity. Auth is the
 * Ocp-Apim-Subscription-Key header. Endpoint and fields confirmed at enablement;
 * the mapping is defensive.
 */
const NAME = 'bing';
const DEFAULT_BASE = 'https://api.bing.microsoft.com/v7.0/search';

export async function search(query, { limit = 10 } = {}) {
    const { apiKey, baseUrl } = await resolveProviderKey(NAME);
    if (!apiKey) return { results: [] };

    const base = baseUrl || DEFAULT_BASE;
    const url = `${base}?q=${encodeURIComponent(query)}&count=${Number(limit) || 10}`;
    const data = await requestJson(NAME, url, { headers: { 'Ocp-Apim-Subscription-Key': apiKey } });
    return { results: toResults(data?.webPages?.value, r => ({ url: r.url, title: r.name, snippet: r.snippet })) };
}
