import Parser from 'rss-parser';
import { listEntries } from '../../darkweb/catalogStore.js';
import { guardedFetch } from '../../darkweb/catalogUrlGuard.js';
import { torConfigured, torFetchFeed } from '../../tor/torHttp.js';
import { normalizeVictim, victimMatchesAsset, victimToContentItem } from '../../../application/ransomwareVictim.js';
import { AssetKind } from '../../../domain/enums/AssetKind.js';
import logger from '../../logger.js';

/**
 * Ransomware RSS feeds, as listed in the dark-web catalog.
 *
 * deepdarkCTI lists an RSS feed next to some ransomware groups. Each post's
 * title is a victim; a post that names a watched domain or opted-in keyword
 * becomes a ransomware listing by that group — the same incident the trackers
 * raise for it, not a second one.
 *
 * Clearweb feeds go through the network guard (https, public addresses only,
 * re-checked on redirect, body capped); a feed the catalog refresh already
 * refused is skipped. Onion feeds are read through Tor when it is configured,
 * and skipped (logged) when it is not.
 */

const NAME = 'ransomwarefeeds';
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const parser = new Parser();

export async function unconfiguredReason() {
    return null;
}

function watchedOf(assets) {
    return assets.filter(a => a.kind === AssetKind.DOMAIN || (a.kind === AssetKind.KEYWORD && a.reconEnabled === true));
}

const isOnion = url => {
    try {
        return new URL(url).hostname.endsWith('.onion');
    } catch {
        return false;
    }
};

/**
 * @param {Array<object>} assets
 * @param {{ fetchOnion?: ((url: string) => Promise<string>) | null }} [options]
 */
export async function fetch(assets = [], { fetchOnion = torConfigured() ? torFetchFeed : null } = {}) {
    const watched = watchedOf(assets);
    if (watched.length === 0) return [];

    const feeds = (await listEntries({ category: 'ransomware_gang' })).filter(e => e.rssUrl && !e.guardRejection);
    const items = [];
    let skippedOnion = 0;

    for (const entry of feeds) {
        let body;
        try {
            if (isOnion(entry.rssUrl)) {
                if (!fetchOnion) {
                    skippedOnion++;
                    continue;
                }
                body = await fetchOnion(entry.rssUrl);
            } else {
                body = (await guardedFetch(entry.rssUrl, { maxBytes: MAX_FEED_BYTES })).body;
            }
            const feed = await parser.parseString(body);
            for (const post of feed.items ?? []) {
                const victim = normalizeVictim({ post_title: post.title, group_name: entry.name, url: post.link });
                if (victim && watched.some(asset => victimMatchesAsset(victim, asset))) items.push(victimToContentItem(victim, NAME));
            }
        } catch (err) {
            logger.warn({ err: err.message, source: NAME, group: entry.name }, 'Ransomware feed could not be read');
        }
    }

    if (skippedOnion > 0) logger.info({ source: NAME, skipped: skippedOnion }, 'Onion ransomware feeds skipped: Tor not configured');
    return items;
}
