import { resolveSourceKey } from '../breachSourceConfig.js';
import { requestJson, queryableAssets, recordToItem, pickSecret } from './vendorClient.js';
import logger from '../../logger.js';

/**
 * Intel 471 connector. Same contract as the other vendors; Intel 471 uses HTTP
 * Basic auth (email:apikey). The stored key is "email:apikey"; if only a token
 * is stored it is sent as the password with an empty user. Endpoints and
 * response fields are confirmed against live docs at enablement.
 */

const NAME = 'intel471';
const DEFAULT_BASE = 'https://api.intel471.com';

export async function unconfiguredReason() {
    const { apiKey } = await resolveSourceKey(NAME);
    return apiKey ? null : 'No Intel 471 API key configured';
}

function basicAuth(apiKey) {
    // Stored as "email:apikey"; tolerate a bare token too.
    const pair = apiKey.includes(':') ? apiKey : `:${apiKey}`;
    return `Basic ${Buffer.from(pair).toString('base64')}`;
}

export async function fetch(assets) {
    const { apiKey, baseUrl } = await resolveSourceKey(NAME);
    if (!apiKey) return [];

    const base = baseUrl || DEFAULT_BASE;
    const items = [];

    for (const asset of queryableAssets(assets)) {
        const value = asset.value.replace(/^\*?@/, '');
        try {
            const data = await requestJson(NAME, `${base}/v1/credentials?credential=${encodeURIComponent(value)}&count=200`, {
                headers: { Authorization: basicAuth(apiKey) },
            });
            for (const rec of data?.credentials ?? data?.credentialOccurrences ?? []) {
                const item = recordToItem({
                    email: rec.credential?.identifier ?? rec.email,
                    secret: pickSecret(rec.credential ?? rec),
                    ref: rec.breachName ? `intel471:${rec.breachName}` : null,
                });
                if (item) items.push(item);
            }
        } catch (err) {
            logger.warn({ err, source: NAME, assetKind: asset.kind }, 'Intel 471 query failed for an asset');
        }
    }

    return items;
}
