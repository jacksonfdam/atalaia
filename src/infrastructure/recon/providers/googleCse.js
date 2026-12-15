import { requestJson } from './searchHttp.js';
import { toResults } from './resultMap.js';
import { resolveProviderKey } from '../searchProviderConfig.js';

/**
 * Google Custom Search connector — cheap but low fidelity: CSE drops or weakens
 * several dork operators, so findings from it are recorded `unverified` (the
 * registry's `fidelity: 'low'` drives that). CSE needs a search-engine id (`cx`)
 * alongside the key; it is carried in the provider's `baseUrl` config field.
 */
const NAME = 'googlecse';
const ENDPOINT = 'https://www.googleapis.com/customsearch/v1';

export async function search(query, { limit = 10 } = {}) {
    const { apiKey, baseUrl: cx } = await resolveProviderKey(NAME);
    if (!apiKey || !cx) return { results: [] };

    const num = Math.min(Number(limit) || 10, 10); // CSE caps at 10 per page
    const url = `${ENDPOINT}?key=${encodeURIComponent(apiKey)}&cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(query)}&num=${num}`;
    const data = await requestJson(NAME, url);
    return { results: toResults(data?.items, r => ({ url: r.link, title: r.title, snippet: r.snippet })) };
}
