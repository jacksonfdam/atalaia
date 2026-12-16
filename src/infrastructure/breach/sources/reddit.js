import Parser from 'rss-parser';
import { ingest } from './manualImport.js';
import { resolveSourceSettings } from '../breachSourceConfig.js';
import { toListingUrl } from '../../feeds/redditFeed.js';
import { evaluateAssetMatch } from '../../../application/assetMatch.js';
import { FEED_TIMEOUT_MS } from '../../feeds/feedUtils.js';
import logger from '../../logger.js';

/**
 * Reddit as a breach-chatter source — free, open, operator-configured.
 *
 * Unlike the Reddit *vulnerability* feed (which keeps only CVE-bearing posts),
 * this source reads a list of subreddit listings the operator configures in the
 * console and matches each post's text against the monitored breach assets
 * (emails, usernames, domains, keywords). It is the autonomous sibling of
 * manual import: no crawler of its own, just public RSS the operator points at.
 *
 * The subreddit list lives in the source's non-secret `config_json`
 * (`{ subreddits: [...] }`); there is no key. Each entry is a bare subreddit
 * (`netsec`, `r/netsec`), a combined listing, a saved search, or a full RSS URL
 * — the same expansion the vuln feed uses. Off by default: with no subreddits
 * configured it never collects. Post contents are never logged.
 */

const NAME = 'reddit';

// A Reddit-specific User-Agent with a generic project contact — no personal
// address. Reddit asks automated clients for a unique, descriptive UA; the repo
// URL is the contact. Override with REDDIT_USER_AGENT if a deployment needs its
// own.
const USER_AGENT =
    process.env.REDDIT_USER_AGENT ||
    'Atalaia/1.0 (security breach monitor; +https://github.com/jacksonfdam/atalaia)';

const parser = new Parser({
    timeout: FEED_TIMEOUT_MS,
    headers: { 'User-Agent': USER_AGENT },
});

/**
 * The configured subreddit entries, as the operator typed them (trimmed,
 * blanks dropped). The raw entries — not expanded URLs — so the console can
 * show them back unchanged.
 *
 * @returns {Promise<string[]>}
 */
export async function configuredSubreddits() {
    const settings = await resolveSourceSettings(NAME);
    const list = Array.isArray(settings?.subreddits) ? settings.subreddits : [];
    return list.map(entry => String(entry ?? '').trim()).filter(Boolean);
}

export async function unconfiguredReason() {
    const subs = await configuredSubreddits();
    if (subs.length === 0) {
        return 'No subreddits configured (add at least one in the console)';
    }
    return null;
}

/**
 * Fetch each configured listing and emit normalized content items for posts
 * that match at least one monitored asset. One item per matching post; its
 * `recordCount` is the post's own line count, like a manual paste.
 *
 * @param {Array<{ kind: string, value: string }>} assets
 * @returns {Promise<Array<{ text: string, ref: string|null, recordCount: number }>>}
 */
export async function fetch(assets = []) {
    if (!assets || assets.length === 0) return [];

    const entries = await configuredSubreddits();
    const urls = [...new Set(entries.map(toListingUrl).filter(Boolean))];
    if (urls.length === 0) return [];

    const items = [];
    for (const url of urls) {
        let feed;
        try {
            feed = await parser.parseURL(url);
        } catch (err) {
            logger.warn({ err, source: NAME, url }, 'Failed to read Reddit listing');
            continue;
        }

        for (const post of feed.items ?? []) {
            const text = [post.title, post.contentSnippet ?? post.content]
                .filter(Boolean)
                .join('\n')
                .trim();
            if (!text) continue;

            const normalized = ingest({ sourceUrl: post.link ?? url, content: text });
            for (const item of normalized) {
                if (assets.some(asset => evaluateAssetMatch(asset, item.text).verdict !== 'no_match')) {
                    items.push(item);
                }
            }
        }
    }

    return items;
}
