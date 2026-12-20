import { USER_AGENT } from '../../feeds/feedUtils.js';
import { SourceRateLimited } from './sourceErrors.js';
import { HOSTNAME, isSubdomainOf } from './ctCommon.js';
import { loadRules, matchRule } from './archiveRules.js';

/**
 * The Internet Archive's capture index (the CDX server), read for what it
 * remembers about an owned domain: hostnames that were once served, and archived
 * URLs that match a sensitive-path rule derived from the dork catalog.
 *
 * Everything here is historical. An archived host or URL says it was once public,
 * never that it is live: Atalaia sends nothing to the host and never fetches an
 * archived copy. The only request goes to web.archive.org and carries the domain
 * name.
 *
 * Archived URLs often carry tokens and session ids in the query string, so a stored
 * URL is rebuilt from a parsed one as `scheme://host/path`: query, fragment and
 * userinfo never reach an item.
 *
 * The archive does not forget, so this source only adds (`accumulates`): a list cut
 * by a cap is safe, and is recorded as truncated rather than failed.
 */

const CDX = 'https://web.archive.org/cdx/search/cdx';
const TIMEOUT_MS = 60_000;
// Well under the documented server maximum of 150000 rows.
export const PAGE_ROWS = 10_000;
export const MAX_PAGES = 5;
export const PAGE_DELAY_MS = 1_000;
export const MAX_URLS = 500;
// A stored URL is a btree key (unique per asset, kind, value; Postgres caps an index row near 2.7 KB),
// so an over-long one would fail the whole domain's reconcile on every run. Drop it instead.
export const MAX_URL_LENGTH = 1024;
const MAX_HOSTS = 1000;

export const kinds = ['archived_host', 'archived_url'];

const SEVERITY_RANK = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
const rank = severity => SEVERITY_RANK[severity] ?? 0;
const dateOf = timestamp => `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}`;

/**
 * A path with what is not a path taken out: parameters (`;jsessionid=...`) on every
 * segment, and anything after an encoded `?` or `#` (`%3F`, `%23`), where an archived
 * URL kept its query. A token that is a plain path segment cannot be told apart and is
 * stored as archived.
 */
function cleanPath(pathname) {
    const encoded = pathname.search(/%3f|%23/i);
    const path = encoded === -1 ? pathname : pathname.slice(0, encoded);
    return path.split('/').map(segment => segment.split(';')[0]).join('/');
}

/** The highest-severity rule that matches a path, or null. */
function bestRule(rules, pathname) {
    let best = null;
    for (const rule of rules) {
        if (matchRule(rule, pathname) && (best === null || rank(rule.severityHint) > rank(best.severityHint))) best = rule;
    }
    return best;
}

/**
 * Turn CDX rows into surface items. Pure, for the tests.
 * @param {string} domain
 * @param {Array<[string, string, string]>} rows  [original, timestamp, statuscode]
 * @param {{ rules?: Array }} [options]
 * @returns {{ items: Array, truncatedUrls: boolean, truncatedHosts: boolean }}
 */
export function parseCaptures(domain, rows, { rules = loadRules() } = {}) {
    const apex = domain.toLowerCase();
    const hosts = new Map();
    const urls = new Map();

    for (const [original, timestamp] of rows) {
        if (!/^\d{14}$/.test(String(timestamp))) continue;
        let url;
        try {
            url = new URL(String(original));
        } catch {
            continue;
        }
        if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) continue;
        const host = url.hostname;
        if (!HOSTNAME.test(host) || (host !== apex && !isSubdomainOf(apex, host))) continue;

        if (host !== apex && (!hosts.has(host) || timestamp < hosts.get(host))) hosts.set(host, timestamp);

        const path = cleanPath(url.pathname);
        const rule = bestRule(rules, path);
        if (!rule) continue;
        const value = `${url.protocol}//${host}${path}`;
        if (value.length > MAX_URL_LENGTH) continue;
        const seen = urls.get(value);
        if (!seen || timestamp < seen.timestamp) urls.set(value, { value, timestamp, rule });
    }

    const hostItems = [...hosts.entries()].sort(([a], [b]) => a.localeCompare(b));
    const urlItems = [...urls.values()].sort(
        (a, b) => rank(b.rule.severityHint) - rank(a.rule.severityHint) || a.timestamp.localeCompare(b.timestamp) || a.value.localeCompare(b.value)
    );

    return {
        items: [
            ...hostItems.slice(0, MAX_HOSTS).map(([value, timestamp]) => ({ kind: 'archived_host', value, details: { firstCaptured: dateOf(timestamp) } })),
            ...urlItems.slice(0, MAX_URLS).map(({ value, timestamp, rule }) => ({
                kind: 'archived_url',
                value,
                details: {
                    category: rule.category,
                    title: rule.title,
                    severityHint: rule.severityHint,
                    ruleId: rule.ruleId,
                    firstCaptured: dateOf(timestamp),
                    timestamp,
                },
            })),
        ],
        truncatedUrls: urlItems.length > MAX_URLS,
        truncatedHosts: hostItems.length > MAX_HOSTS,
    };
}

async function defaultFetchPage(url) {
    const response = await globalThis.fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return {
        status: response.status,
        retryAfter: response.headers.get('retry-after'),
        body: response.ok ? await response.json() : null,
    };
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function retryAfterSeconds(header) {
    const seconds = Number(header);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/**
 * Split a CDX json body into its data rows and the resume key, if any: the
 * documented shape is a header row, the rows, then (only when more exist) an empty
 * array followed by a one-element array holding the key.
 */
function readPage(body) {
    if (!Array.isArray(body) || !body.every(Array.isArray)) throw new Error('Wayback returned an unexpected response');
    if (body.length === 0) return { rows: [], resumeKey: null };
    const end = body.findIndex(entry => entry.length === 0);
    const rows = body.slice(1, end === -1 ? body.length : end);
    if (!rows.every(entry => entry.length >= 2)) throw new Error('Wayback returned an unexpected response');
    const key = end === -1 ? null : body[end + 1]?.[0];
    return { rows, resumeKey: typeof key === 'string' && key ? key : null };
}

/**
 * @param {{ value: string }} asset - an owned domain
 * @param {{ fetchPage?: Function, rules?: Array, sleep?: Function }} [deps]
 * @returns {Promise<{ items: Array, truncated: string[] }>}
 */
export async function collect(asset, { fetchPage = defaultFetchPage, rules = loadRules(), sleep = defaultSleep } = {}) {
    const params = new URLSearchParams({
        url: asset.value,
        matchType: 'domain',
        output: 'json',
        fl: 'original,timestamp,statuscode',
        collapse: 'urlkey',
        filter: 'statuscode:[23]..',
        limit: String(PAGE_ROWS),
        showResumeKey: 'true',
    });

    const rows = [];
    let resumeKey = null;
    let more = false;
    for (let pageNumber = 1; pageNumber <= MAX_PAGES; pageNumber += 1) {
        if (pageNumber > 1) await sleep(PAGE_DELAY_MS);
        const query = new URLSearchParams(params);
        if (resumeKey) query.set('resumeKey', resumeKey);
        const { status, retryAfter, body } = await fetchPage(`${CDX}?${query}`);
        if (status < 200 || status >= 300) {
            const message = `Wayback responded ${status}`;
            if (status === 429 || retryAfter !== null) throw new SourceRateLimited(message, { retryAfterSeconds: retryAfterSeconds(retryAfter) });
            throw new Error(message);
        }
        const page = readPage(body);
        rows.push(...page.rows);
        resumeKey = page.resumeKey;
        more = resumeKey !== null;
        if (!more) break;
    }

    const { items, truncatedUrls, truncatedHosts } = parseCaptures(asset.value, rows, { rules });
    const truncated = [];
    if (more || truncatedHosts) truncated.push('captures');
    if (truncatedUrls) truncated.push('urls');
    return { items, truncated };
}
