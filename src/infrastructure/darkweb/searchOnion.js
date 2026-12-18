import * as cheerio from 'cheerio';
import { ONION_ENGINES, engineQueryUrl } from './onionSearchEngines.js';
import { torFetchHtml } from '../tor/torHttp.js';
import { guardedFetch } from './catalogUrlGuard.js';
import { hostLabels } from './catalogStore.js';
import { sanitizeHtml } from '../tor/htmlText.js';
import { maskSnippet } from './snippet.js';

/**
 * Query onion search engines and collect the onion pages they point at.
 *
 * Ported from apurvsinghgautam/robin (search.py, MIT): redirect-wrapper
 * unwrapping, engine-host exclusion, tracking-parameter dedup, a per-host cap,
 * and the child-abuse-material filter, which drops such a result before
 * anything else sees it. Each engine is reported as ok, empty (answered with
 * nothing) or failed (did not answer), and one failing never stops the rest:
 * "no engine answered" is not the same as "the dark web has nothing".
 */

const ONION_URL = /https?:\/\/[a-z0-9.-]+\.onion[^\s"'<>]*/gi;
const TRACKING = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'referrer', 'source', 'sid', 'session']);
const MAX_TITLE = 200;
const PER_HOST = 3;
const AHMIA = 'Ahmia (clearweb)';
const SNIPPET_DEPTH = 4;
const BLOCKS = 'p, div, li, tr, td, th, br, h1, h2, h3, h4, h5, h6, section, article, span, cite, small, dd, dt, blockquote';

// Child sexual abuse material: never listed, labelled or fetched. Unambiguous
// patterns only, so an adult or leak title is not dropped with them. (Robin.)
const ABUSE = new RegExp([
    'child\\W{0,3}(?:porn|sex|rape|nud)',
    '(?:rape|porn|sex)\\W{0,3}child',
    '\\bpedo(?:phil\\w*|s)?\\b',
    '\\bpthc\\b', '\\bjailbait\\b', '\\bpreteens?\\b', '\\blolitas?\\b', '\\bhurtcore\\b',
    '\\bkidflix', '\\bonly\\W{0,3}kids',
    '\\bkid(?:s|dy|die)?\\W{0,3}(?:porn|sex|nud)',
    '\\bunderage\\W{0,3}(?:porn|sex|nud|girls?|boys?)',
    '\\bcp\\W{0,3}(?:porn|videos?|links?|archive|collection)\\b',
    '\\bcsam\\b',
].join('|'), 'i');

/** @param {{ title?: string, url?: string, snippet?: string }} result */
export function isAbuseMaterial({ title = '', url = '', snippet = '' } = {}) {
    let decoded = url;
    try { decoded = decodeURIComponent(url); } catch { /* keep raw */ }
    return ABUSE.test(`${title} ${url} ${decoded} ${snippet}`);
}

const hostOf = url => {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
};
const isOnion = url => hostOf(url).endsWith('.onion');

function onionUrlsIn(value) {
    const out = [];
    for (const candidate of [value, safeDecode(value)]) out.push(...(String(candidate).match(ONION_URL) ?? []));
    return out;
}
function safeDecode(v) {
    try { return decodeURIComponent(v); } catch { return v; }
}

/** The external onion page an anchor points at, or null. */
function targetOf(href, engineHost) {
    if (!href) return null;
    let parsed;
    try { parsed = new URL(href, `http://${engineHost}/`); } catch { return null; }
    const own = parsed.hostname.toLowerCase() === engineHost;
    if (own) {
        // A redirect wrapper on the engine's own host carries the target in a parameter.
        for (const value of parsed.searchParams.values()) {
            const nested = onionUrlsIn(value).find(u => isOnion(u) && hostOf(u) !== engineHost);
            if (nested) return nested;
        }
        return null;
    }
    const direct = onionUrlsIn(href).find(u => isOnion(u) && hostOf(u) !== engineHost);
    return direct ?? null;
}

/** Page identity: host and path, query minus tracking parameters. */
function dedupKey(url) {
    try {
        const u = new URL(url);
        const kept = [...u.searchParams.entries()].filter(([k]) => !TRACKING.has(k.toLowerCase())).sort();
        const query = new URLSearchParams(kept).toString();
        return `${u.protocol}//${u.hostname.toLowerCase()}${safeDecode(u.pathname).replace(/\/+$/, '')}${query ? `?${query}` : ''}`;
    } catch {
        return url;
    }
}

function cleanUrl(url) {
    try {
        const u = new URL(url);
        for (const key of [...u.searchParams.keys()]) if (TRACKING.has(key.toLowerCase())) u.searchParams.delete(key);
        return u.toString();
    } catch {
        return url;
    }
}

const usefulTitle = t => t.length >= 4 && /[\p{L}\p{N}]/u.test(t);

/**
 * Which result each element near a result link belongs to: one pass over the
 * links, walking SNIPPET_DEPTH ancestors up from each. An element that holds
 * two different results is marked MIXED, so no snippet is ever read from it.
 * Linear in links × depth, so a hostile page of thousands of links costs no
 * more than reading it.
 */
const MIXED = Symbol('mixed');
function ownersOf($, anchors, keyOf) {
    const owner = new Map();
    for (const a of anchors) {
        const key = keyOf.get(a);
        if (!key) continue;
        let node = $(a).parent();
        for (let depth = 0; depth < SNIPPET_DEPTH && node.length && !node.is('body, html'); depth++) {
            const el = node.get(0);
            const seen = owner.get(el);
            if (seen === undefined) owner.set(el, key);
            else if (seen !== key) owner.set(el, MIXED);
            node = node.parent();
        }
    }
    return owner;
}

/**
 * The description an engine prints beside a result, unmasked: the text of the
 * nearest enclosing element that points at this one result and no other,
 * without its links or the address itself. An engine that lists bare links,
 * or wraps all its results in one box, gives no snippet rather than a
 * neighbour's text. The caller checks it for abuse material, then masks it.
 */
function rawSnippetFor($, anchor, url, owner) {
    const key = dedupKey(url);
    const host = hostOf(url);
    let node = $(anchor);
    for (let depth = 0; depth < SNIPPET_DEPTH; depth++) {
        node = node.parent();
        if (!node.length || node.is('body, html')) return '';
        if (owner.get(node.get(0)) !== key) return '';
        const copy = node.clone();
        copy.find('a').remove();
        copy.find(BLOCKS).each((_, el) => { $(el).append(' '); });
        const text = copy.text()
            .replace(ONION_URL, m => (hostOf(m) === host ? ' ' : m))
            .split(host).join(' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (text) return text;
    }
    return '';
}

/**
 * The onion pages a result page links to, each with the engine's masked
 * description of it when there is one.
 * @param {string} html  Sanitized markup (never raw)
 * @param {string} engineHost
 * @returns {Array<{ url: string, title: string, snippet: string }>}
 */
export function extractResults(html, engineHost) {
    const $ = cheerio.load(sanitizeHtml(html));
    const host = String(engineHost).toLowerCase();
    const seen = new Set();
    const out = [];
    const anchors = $('a[href]').toArray();
    const keyOf = new Map();
    for (const a of anchors) {
        const target = targetOf($(a).attr('href'), host);
        if (target) keyOf.set(a, dedupKey(cleanUrl(target)));
    }
    const owner = ownersOf($, anchors, keyOf);
    anchors.forEach(a => {
        const target = targetOf($(a).attr('href'), host);
        if (!target) return;
        const url = cleanUrl(target);
        const key = dedupKey(url);
        if (seen.has(key)) return;
        let title = $(a).text().replace(/\s+/g, ' ').trim();
        if (!usefulTitle(title)) title = hostOf(url);
        if (title.length > MAX_TITLE) title = `${title.slice(0, MAX_TITLE).trimEnd()}…`;
        const raw = rawSnippetFor($, a, url, owner);
        if (isAbuseMaterial({ title, url, snippet: raw })) return;
        seen.add(key);
        out.push({ url, title, snippet: maskSnippet(raw) });
    });
    return out;
}

function capPerHost(results, limit = PER_HOST) {
    const counts = new Map();
    return results.filter(r => {
        const host = hostOf(r.url);
        const n = counts.get(host) ?? 0;
        if (n >= limit) return false;
        counts.set(host, n + 1);
        return true;
    });
}

async function withLabels(results, labelHosts) {
    const labels = results.length ? await labelHosts(results.map(r => hostOf(r.url))) : {};
    return results.map(r => ({ ...r, hostLabel: labels[hostOf(r.url)] ?? null }));
}

async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i]);
        }
    }));
    return out;
}

/**
 * @param {string} query
 * @param {{ engines?: Array<object>, maxPerEngine?: number, concurrency?: number, fetchHtml?: Function, labelHosts?: Function }} [options]
 * @returns {Promise<{ results: Array<{ url: string, title: string, engine: string, hostLabel: string|null }>, engines: Array<{ engine: string, status: 'ok'|'empty'|'failed', results: number, error: string }> }>}
 */
export async function searchOnion(query, { engines = ONION_ENGINES, maxPerEngine = 50, concurrency = 4, fetchHtml = torFetchHtml, labelHosts = hostLabels } = {}) {
    const perEngine = await mapLimit(engines, concurrency, async engine => {
        try {
            const html = await fetchHtml(engineQueryUrl(engine, query));
            const links = extractResults(html, engine.host).slice(0, maxPerEngine);
            return { engine, links, record: { engine: engine.name, status: links.length ? 'ok' : 'empty', results: links.length, error: '' } };
        } catch (err) {
            return { engine, links: [], record: { engine: engine.name, status: 'failed', results: 0, error: err.message } };
        }
    });

    const seen = new Set();
    const merged = [];
    for (const { engine, links } of perEngine) {
        for (const link of links) {
            const key = dedupKey(link.url);
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push({ ...link, engine: engine.name });
        }
    }
    return { results: await withLabels(capPerHost(merged), labelHosts), engines: perEngine.map(p => p.record) };
}

/**
 * Ahmia's clearweb front end, for when Tor is not configured. Fewer engines,
 * so the caller says the search was a fallback.
 * @param {string} query
 * @returns {Promise<{ results: Array<object>, engines: Array<object> }>}
 */
export async function ahmiaClearwebSearch(query, { fetchPage = guardedFetch, labelHosts = hostLabels, maxResults = 50 } = {}) {
    const url = `https://ahmia.fi/search/?q=${encodeURIComponent(String(query ?? '').trim()).replace(/%20/g, '+')}`;
    try {
        const res = await fetchPage(url);
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        // Ahmia sends a visitor without its per-visit form token back to the
        // home page. That page is not an answer, and Atalaia does not fetch the
        // token to get around it: it is reported, and Tor is the way to search.
        if (!/class="[^"]*\bresult\b|redirect_url=/.test(res.body)) {
            throw new Error('Ahmia answered with its home page, not a results page (it asks for a per-visit token Atalaia does not work around); configure Tor to search onion engines');
        }
        const links = extractResults(res.body, 'ahmia.fi').slice(0, maxResults).map(l => ({ ...l, engine: AHMIA }));
        return {
            results: await withLabels(capPerHost(links), labelHosts),
            engines: [{ engine: AHMIA, status: links.length ? 'ok' : 'empty', results: links.length, error: '' }],
        };
    } catch (err) {
        return { results: [], engines: [{ engine: AHMIA, status: 'failed', results: 0, error: err.message }] };
    }
}
