import { resolveSourceKey } from '../breachSourceConfig.js';
import { requestJson } from './vendorClient.js';
import { normalizeVictim, victimMatchesAsset, victimToContentItem } from '../../../application/ransomwareVictim.js';
import { AssetKind } from '../../../domain/enums/AssetKind.js';
import logger from '../../logger.js';

/**
 * ransomware.live — public tracker of ransomware leak-site victim posts.
 *
 * Atalaia asks its victim search about each monitored domain (owned or third
 * party) and each keyword the operator opted in, and keeps only the listings that
 * really name that asset. Nothing is fetched from the leak sites themselves; the
 * tracker already did that.
 *
 * The free API needs no key and is rate limited; its terms may restrict
 * commercial use. A PRO key, when stored (or pinned by RANSOMWARELIVE_API_KEY),
 * switches to the PRO API with an `X-API-KEY` header. Either way a failed query
 * costs that asset only.
 */

const NAME = 'ransomwarelive';
const FREE_BASE = 'https://api.ransomware.live/v2';
const PRO_BASE = 'https://api-pro.ransomware.live';

export async function unconfiguredReason() {
    return null;
}

/** The assets worth asking about: domains, and keywords the operator opted in. */
function queryable(assets) {
    return assets.filter(a => a.kind === AssetKind.DOMAIN || (a.kind === AssetKind.KEYWORD && a.reconEnabled === true));
}

/** The records in a response, whatever envelope it came in. */
function recordsOf(data) {
    if (Array.isArray(data)) return data;
    for (const key of ['victims', 'data', 'results']) {
        if (Array.isArray(data?.[key])) return data[key];
    }
    return [];
}

export async function fetch(assets = []) {
    const { apiKey } = await resolveSourceKey(NAME);
    const items = [];

    for (const asset of queryable(assets)) {
        const term = encodeURIComponent(asset.value);
        const [url, options] = apiKey
            ? [`${PRO_BASE}/victims/search?q=${term}`, { headers: { 'X-API-KEY': apiKey } }]
            : [`${FREE_BASE}/searchvictims/${term}`, { headers: {} }];
        try {
            const data = await requestJson(NAME, url, options);
            for (const raw of recordsOf(data)) {
                const victim = normalizeVictim(raw);
                if (victim && victimMatchesAsset(victim, asset)) items.push(victimToContentItem(victim, NAME));
            }
        } catch (err) {
            logger.warn({ err, source: NAME, assetKind: asset.kind }, 'ransomware.live query failed for an asset');
        }
    }

    return items;
}
