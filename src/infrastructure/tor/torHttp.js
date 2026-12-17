import http from 'node:http';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { htmlToText, sanitizeHtml } from './htmlText.js';
import { USER_AGENT } from '../feeds/feedUtils.js';

/**
 * HTTP over Tor, for onion addresses.
 *
 * Every request goes through a SOCKS5h agent to TOR_SOCKS_URL, so names are
 * resolved by Tor and environment proxy variables are never consulted. Only
 * `.onion` hosts are allowed unless a call opts in (the Tor health check), a
 * redirect may only lead to another onion address (at most three), every body
 * is capped, and only text responses are accepted. Pages come back as text, or
 * as sanitized markup for link extraction; neither is ever persisted.
 *
 * Tor is used as the transport an onion address needs, not to get around a
 * block: a refusal, challenge or rate limit is the caller's failure to report.
 */

export class TorNotConfiguredError extends Error {
    constructor() { super('Tor is not configured: set TOR_SOCKS_URL'); this.name = 'TorNotConfiguredError'; }
}
export class OnionOnlyError extends Error {
    constructor(url) { super(`not an onion address: ${url}`); this.name = 'OnionOnlyError'; }
}
export class RedirectRefusedError extends Error {
    constructor(reason) { super(`redirect refused: ${reason}`); this.name = 'RedirectRefusedError'; }
}
export class BodyTooLargeError extends Error {
    constructor(maxBytes) { super(`body larger than ${maxBytes} bytes`); this.name = 'BodyTooLargeError'; }
}
export class NotTextError extends Error {
    constructor(type) { super(`not a text response: ${type || 'no content type'}`); this.name = 'NotTextError'; }
}

/** A site that answered with an error, a challenge or a rate limit: nothing to read. */
export class HttpStatusError extends Error {
    constructor(status) { super(`the site answered ${status}`); this.name = 'HttpStatusError'; this.status = status; }
}

const MAX_REDIRECTS = 3;
const CONNECT_TIMEOUT_MS = 30000;
const CHECK_URL = 'https://check.torproject.org/api/ip';
const TEXT_TYPES = /^(text\/|application\/(xhtml\+xml|xml|rss\+xml|atom\+xml|json))/i;

export function torConfigured() {
    return Boolean(process.env.TOR_SOCKS_URL);
}

let cachedAgent = null;
function torAgent() {
    const url = process.env.TOR_SOCKS_URL;
    if (!cachedAgent || cachedAgent.url !== url) {
        cachedAgent = { url, agent: new SocksProxyAgent(url, { timeout: CONNECT_TIMEOUT_MS }) };
    }
    return cachedAgent.agent;
}

function isOnion(url) {
    try {
        return new URL(url).hostname.toLowerCase().endsWith('.onion');
    } catch {
        return false;
    }
}

/** GET one address through the agent, capped. Plain http for onion, https otherwise. */
async function socksTransport(url, { agent, maxBytes, timeoutMs, headers }) {
    const { protocol } = new URL(url);
    const lib = protocol === 'https:' ? await import('node:https') : http;
    return new Promise((resolve, reject) => {
        const req = lib.get(url, { agent, headers, timeout: timeoutMs }, res => {
            const chunks = [];
            let size = 0;
            res.on('data', chunk => {
                size += chunk.length;
                if (size > maxBytes) {
                    req.destroy();
                    reject(new BodyTooLargeError(maxBytes));
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
            res.on('error', reject);
        });
        req.on('timeout', () => req.destroy(new Error(`timed out after ${timeoutMs} ms`)));
        req.on('error', reject);
    });
}

async function torGet(url, { maxBytes = 2 * 1024 * 1024, allowClearweb = false, timeoutMs = 70000, transport = socksTransport, accept = 'text/html,text/plain;q=0.9' } = {}) {
    if (!torConfigured()) throw new TorNotConfiguredError();
    if (!allowClearweb && !isOnion(url)) throw new OnionOnlyError(url);

    const agent = torAgent();
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const res = await transport(current, { agent, maxBytes, timeoutMs, headers: { 'User-Agent': USER_AGENT, Accept: accept } });
        if (res.status >= 300 && res.status < 400 && res.headers?.location) {
            const next = new URL(res.headers.location, current).toString();
            if (!allowClearweb && !isOnion(next)) throw new RedirectRefusedError(`${current} → ${next} leaves the onion space`);
            current = next;
            continue;
        }
        if (res.status < 200 || res.status >= 300) throw new HttpStatusError(res.status);
        const type = res.headers?.['content-type'] ?? '';
        if (!TEXT_TYPES.test(type)) throw new NotTextError(type);
        return { status: res.status, finalUrl: current, contentType: type, body: res.body };
    }
    throw new RedirectRefusedError(`more than ${MAX_REDIRECTS} redirects from ${url}`);
}

/**
 * @param {string} url
 * @param {{ maxBytes?: number, allowClearweb?: boolean, timeoutMs?: number, transport?: Function }} [options]
 * @returns {Promise<{ status: number, finalUrl: string, title: string, text: string }>}
 */
export async function torFetchText(url, options = {}) {
    const { status, finalUrl, body } = await torGet(url, options);
    return { status, finalUrl, ...htmlToText(body) };
}

/**
 * Sanitized markup, for extracting result links only. Never persisted.
 * @returns {Promise<string>}
 */
export async function torFetchHtml(url, options = {}) {
    return sanitizeHtml((await torGet(url, options)).body);
}

const FEED_TYPES = /(xml|rss|atom)/i;

/**
 * An RSS or Atom feed's body, for parsing in memory. XML content types only: an
 * HTML page where a feed was expected is refused, not parsed as one.
 * @returns {Promise<string>}
 */
export async function torFetchFeed(url, options = {}) {
    const res = await torGet(url, { ...options, accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9' });
    if (!FEED_TYPES.test(res.contentType)) throw new NotTextError(res.contentType);
    return res.body;
}

/**
 * Whether traffic really leaves through Tor.
 * @returns {Promise<'ok'|'unreachable'|'not_configured'>}
 */
export async function torCheck({ transport } = {}) {
    if (!torConfigured()) return 'not_configured';
    try {
        const { body } = await torGet(CHECK_URL, { allowClearweb: true, maxBytes: 64 * 1024, timeoutMs: 45000, ...(transport ? { transport } : {}) });
        return JSON.parse(body)?.IsTor === true ? 'ok' : 'unreachable';
    } catch {
        return 'unreachable';
    }
}

const HEALTH_TTL_MS = 5 * 60 * 1000;
let health = { state: null, at: 0, pending: false };

/**
 * Tor's state for a health endpoint, which must answer at once and is polled
 * every few seconds: the last torCheck result, refreshed in the background at
 * most every five minutes. 'checking' until the first check has answered.
 * @returns {'ok'|'unreachable'|'not_configured'|'checking'}
 */
export function torHealth({ check = torCheck, now = Date.now() } = {}) {
    if (!torConfigured()) return 'not_configured';
    if (!health.pending && (health.state === null || now - health.at > HEALTH_TTL_MS)) {
        health.pending = true;
        Promise.resolve(check())
            .then(state => { health = { state, at: now, pending: false }; })
            .catch(() => { health = { state: 'unreachable', at: now, pending: false }; });
    }
    return health.state ?? 'checking';
}
