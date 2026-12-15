import Parser from 'rss-parser';
import Vulnerability from '../../domain/entities/Vulnerability.js';
import logger from '../logger.js';
import { FEED_TIMEOUT_MS, USER_AGENT, extractCveId, severityFromText } from './feedUtils.js';

/**
 * Reddit as a community intelligence source.
 *
 * Unlike the single-URL advisory feeds, Reddit is pointed at a *list* of RSS
 * listings — one per subreddit, a combined `/r/a+b+c/new/.rss`, a saved search,
 * or a single thread — set in `REDDIT_FEEDS` (comma- or newline-separated).
 * A bare entry like `netsec` or `r/netsec` is expanded to that subreddit's
 * `new` listing; a full `https://…` entry is used as-is.
 *
 * This is a low-fidelity source by construction. The pipeline deduplicates and
 * correlates on `cve_id`, and the shared RSS logic keeps only items that name a
 * CVE, so the vast majority of community posts are dropped. What survives is
 * mapped to a `Vulnerability` with `source: 'reddit'` and whatever severity the
 * post's own words imply — usually `Unknown`. It is off by default.
 */

const parser = new Parser({
    timeout: FEED_TIMEOUT_MS,
    headers: { 'User-Agent': USER_AGENT },
});

/** Where HackerAlerts posts, used when `REDDIT_FEEDS` is unset. */
export const DEFAULT_FEED = 'https://www.reddit.com/r/HackerAlerts/new/.rss';

/**
 * A subreddit name (letters, digits, underscore), optionally several joined
 * with `+` for a combined listing. Used to validate shorthand entries.
 */
const SUBREDDIT = /^[A-Za-z0-9_]+(?:\+[A-Za-z0-9_]+)*$/;

/** Severity ordering, so the worst mention of a CVE wins a de-duplication. */
const SEVERITY_RANK = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };
const rank = severity => SEVERITY_RANK[severity] ?? 0;

/**
 * Turn one configured entry into a Reddit RSS URL.
 *
 * A full `http(s)://` entry is used verbatim, so combined-subreddit, search and
 * thread URLs all work. A bare `netsec` or `r/netsec` shorthand expands to that
 * subreddit's `new` listing. Blanks and anything that is not a valid subreddit
 * shorthand return `null` and are dropped with a warning.
 *
 * @param {string|null|undefined} entry
 * @returns {string|null}
 */
export function toListingUrl(entry) {
    const trimmed = String(entry ?? '').trim();
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;

    const name = trimmed.replace(/^\/?r\//i, '');
    if (!SUBREDDIT.test(name)) {
        logger.warn({ feed: 'reddit', entry: trimmed }, 'Ignoring unrecognised Reddit feed entry');
        return null;
    }
    return `https://www.reddit.com/r/${name}/new/.rss`;
}

/**
 * The configured list of Reddit RSS URLs, normalized and de-duplicated.
 *
 * @param {string} [raw] - defaults to `REDDIT_FEEDS`; falls back to {@link DEFAULT_FEED}.
 * @returns {string[]}
 */
export function redditUrls(raw = process.env.REDDIT_FEEDS) {
    const source = raw && String(raw).trim() ? raw : DEFAULT_FEED;
    const urls = String(source)
        .split(/[,\n]/)
        .map(toListingUrl)
        .filter(Boolean);
    return [...new Set(urls)];
}

/**
 * Parse one listing into CVE-bearing vulnerabilities. A listing that fails for
 * any reason returns `[]` rather than throwing, so one dead subreddit never
 * sinks the others.
 *
 * @param {string} url
 * @returns {Promise<Vulnerability[]>}
 */
async function fetchListing(url) {
    try {
        const feed = await parser.parseURL(url);
        const items = feed?.items ?? [];
        const vulns = [];

        for (const item of items) {
            const body = item.contentSnippet || item.content || item.summary || '';
            const cveId = extractCveId(item.title, body);
            if (!cveId) continue;

            const { severity, score } = severityFromText(item.title, body);

            vulns.push(
                new Vulnerability({
                    cveId,
                    title: item.title ?? cveId,
                    description: body || 'No description available.',
                    publishedDate: item.isoDate ?? item.pubDate ?? null,
                    type: 'Unknown',
                    severity,
                    source: 'reddit',
                    link: item.link,
                    exploited: false,
                    cvssScore: score,
                })
            );
        }

        return vulns;
    } catch (error) {
        logger.warn({ feed: 'reddit', url, err: error.message }, 'A Reddit listing failed; skipping it');
        return [];
    }
}

/**
 * Fetch every configured listing concurrently and merge the results.
 *
 * Listings are fanned out with `Promise.allSettled`, so a slow or failing one
 * never blocks the rest. Across the merged batch each CVE appears once: the
 * first mention wins, unless a later listing carries the same CVE at a higher
 * severity, in which case the worse one is kept.
 *
 * @returns {Promise<Vulnerability[]>}
 */
export async function fetch() {
    const urls = redditUrls();
    logger.info({ feed: 'reddit', listings: urls.length }, 'Fetching Reddit community intel');

    const settled = await Promise.allSettled(urls.map(fetchListing));

    const byCve = new Map();
    for (const result of settled) {
        if (result.status !== 'fulfilled') continue;
        for (const vuln of result.value) {
            const existing = byCve.get(vuln.cveId);
            if (!existing || rank(vuln.severity) > rank(existing.severity)) {
                byCve.set(vuln.cveId, vuln);
            }
        }
    }

    const vulns = [...byCve.values()];
    logger.info({ feed: 'reddit', count: vulns.length }, 'Parsed Reddit community intel');
    return vulns;
}
