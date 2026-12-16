import { requestJson } from './vendorClient.js';
import { normalizeVictim, victimMatchesAsset, victimToContentItem } from '../../../application/ransomwareVictim.js';
import { AssetKind } from '../../../domain/enums/AssetKind.js';
import logger from '../../logger.js';

/**
 * RansomLook — open tracker of ransomware leak-site posts.
 *
 * Its public API has no victim search, so the source reads the most recent
 * posts once per run and matches every monitored domain and every keyword the
 * operator opted in locally. Posts carry a title and a group, not a website, so
 * a domain matches when the post title is that domain (leak sites often title a
 * post with the victim's domain) and a keyword by whole word.
 *
 * A post's `link` is a path on the group's onion site; the item points at the
 * group's page on RansomLook instead, which an operator can open safely.
 */

const NAME = 'ransomlook';
const BASE = 'https://www.ransomlook.io';
const RECENT = 200;

export async function unconfiguredReason() {
    return null;
}

function queryable(assets) {
    return assets.filter(a => a.kind === AssetKind.DOMAIN || (a.kind === AssetKind.KEYWORD && a.reconEnabled === true));
}

export async function fetch(assets = []) {
    const watched = queryable(assets);
    if (watched.length === 0) return [];

    let posts;
    try {
        posts = await requestJson(NAME, `${BASE}/api/recent/${RECENT}`);
    } catch (err) {
        logger.warn({ err, source: NAME }, 'RansomLook recent posts could not be read');
        return [];
    }

    const items = [];
    for (const raw of Array.isArray(posts) ? posts : []) {
        const victim = normalizeVictim(raw);
        if (!victim) continue;
        if (!watched.some(asset => victimMatchesAsset(victim, asset))) continue;
        const item = victimToContentItem({ ...victim, postUrl: null }, NAME);
        items.push({ ...item, ref: `${BASE}/group/${encodeURIComponent(victim.group)}` });
    }
    return items;
}
