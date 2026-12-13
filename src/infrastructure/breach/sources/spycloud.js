import { resolveSourceKey } from '../breachSourceConfig.js';
import { requestJson, queryableAssets, recordToItem, pickSecret } from './vendorClient.js';
import logger from '../../logger.js';

/**
 * SpyCloud connector — the reference vendor implementation.
 *
 * SpyCloud runs the restricted collection; Atalaia only queries its Enterprise
 * API for the operator's own assets and maps the returned breach records onto
 * the matcher's content-line shape. Auth is a static `X-API-Key` header.
 *
 * Endpoints and the exact response fields are confirmed against SpyCloud's live
 * docs at enablement; the mapping below is defensive so an unexpected shape
 * yields fewer records, never a crash.
 */

const NAME = 'spycloud';
const DEFAULT_BASE = 'https://api.spycloud.io/enterprise-v2';

export async function unconfiguredReason() {
    const { apiKey } = await resolveSourceKey(NAME);
    return apiKey ? null : 'No SpyCloud API key configured';
}

function urlFor(base, asset) {
    if (asset.kind === 'EMAIL') {
        return `${base}/breach/data/emails/${encodeURIComponent(asset.value)}`;
    }
    // EMAIL_PATTERN "*@company.com" and DOMAIN both query the domain endpoint.
    const domain = asset.value.replace(/^\*?@/, '');
    return `${base}/breach/data/domains/${encodeURIComponent(domain)}`;
}

export async function fetch(assets) {
    const { apiKey, baseUrl } = await resolveSourceKey(NAME);
    if (!apiKey) return [];

    const base = baseUrl || DEFAULT_BASE;
    const items = [];

    for (const asset of queryableAssets(assets)) {
        try {
            const data = await requestJson(NAME, urlFor(base, asset), { headers: { 'X-API-Key': apiKey } });
            for (const rec of data?.results ?? []) {
                const item = recordToItem({
                    email: rec.email,
                    username: rec.username,
                    secret: pickSecret(rec),
                    ref: rec.source_id ? `spycloud:source:${rec.source_id}` : rec.spycloud_publish_date ?? null,
                });
                if (item) items.push(item);
            }
        } catch (err) {
            // One asset failing must not sink the others — the cycle uses
            // allSettled on sources, and this keeps one source's assets isolated.
            logger.warn({ err, source: NAME, assetKind: asset.kind }, 'SpyCloud query failed for an asset');
        }
    }

    return items;
}
