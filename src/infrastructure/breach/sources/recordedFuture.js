import { resolveSourceKey } from '../breachSourceConfig.js';
import { requestJson, queryableAssets, recordToItem, pickSecret } from './vendorClient.js';
import logger from '../../logger.js';

/**
 * Recorded Future connector. Same contract as SpyCloud; Recorded Future's
 * Identity API is queried by POST with an `X-RFToken` header. Endpoints and
 * response fields are confirmed against live docs at enablement; the mapping is
 * defensive.
 */

const NAME = 'recordedfuture';
const DEFAULT_BASE = 'https://api.recordedfuture.com';

export async function unconfiguredReason() {
    const { apiKey } = await resolveSourceKey(NAME);
    return apiKey ? null : 'No Recorded Future API key configured';
}

export async function fetch(assets) {
    const { apiKey, baseUrl } = await resolveSourceKey(NAME);
    if (!apiKey) return [];

    const base = baseUrl || DEFAULT_BASE;
    const items = [];

    for (const asset of queryableAssets(assets)) {
        const subject =
            asset.kind === 'DOMAIN' || asset.kind === 'EMAIL_PATTERN'
                ? { domain: asset.value.replace(/^\*?@/, '') }
                : { login: asset.value };

        try {
            const data = await requestJson(NAME, `${base}/identity/credentials/lookup`, {
                method: 'POST',
                headers: { 'X-RFToken': apiKey },
                body: { subjects: [subject], limit: 200 },
            });
            for (const rec of data?.identities ?? data?.results ?? []) {
                const item = recordToItem({
                    email: rec.login ?? rec.email,
                    secret: pickSecret(rec.credentials ?? rec),
                    ref: rec.dump?.name ? `recordedfuture:${rec.dump.name}` : null,
                });
                if (item) items.push(item);
            }
        } catch (err) {
            logger.warn({ err, source: NAME, assetKind: asset.kind }, 'Recorded Future query failed for an asset');
        }
    }

    return items;
}
