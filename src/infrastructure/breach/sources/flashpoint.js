import { resolveSourceKey } from '../breachSourceConfig.js';
import { requestJson, queryableAssets, recordToItem, pickSecret } from './vendorClient.js';
import logger from '../../logger.js';

/**
 * Flashpoint connector. Same contract as the other vendors; Flashpoint's API
 * uses a Bearer token. Endpoints and response fields are confirmed against live
 * docs at enablement; the mapping is defensive.
 */

const NAME = 'flashpoint';
const DEFAULT_BASE = 'https://api.flashpoint.io';

export async function unconfiguredReason() {
    const { apiKey } = await resolveSourceKey(NAME);
    return apiKey ? null : 'No Flashpoint API key configured';
}

export async function fetch(assets) {
    const { apiKey, baseUrl } = await resolveSourceKey(NAME);
    if (!apiKey) return [];

    const base = baseUrl || DEFAULT_BASE;
    const items = [];

    for (const asset of queryableAssets(assets)) {
        const param =
            asset.kind === 'EMAIL'
                ? `email=${encodeURIComponent(asset.value)}`
                : `domain=${encodeURIComponent(asset.value.replace(/^\*?@/, ''))}`;

        try {
            const data = await requestJson(NAME, `${base}/sources/v2/credentials?${param}&size=200`, {
                headers: { Authorization: `Bearer ${apiKey}` },
            });
            for (const rec of data?.data ?? data?.items ?? []) {
                const item = recordToItem({
                    email: rec.email ?? rec.username,
                    secret: pickSecret(rec),
                    ref: rec.breach?.title ? `flashpoint:${rec.breach.title}` : rec.source ?? null,
                });
                if (item) items.push(item);
            }
        } catch (err) {
            logger.warn({ err, source: NAME, assetKind: asset.kind }, 'Flashpoint query failed for an asset');
        }
    }

    return items;
}
