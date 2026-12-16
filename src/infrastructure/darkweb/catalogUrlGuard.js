import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import https from 'node:https';
import { USER_AGENT } from '../feeds/feedUtils.js';

/**
 * The network guard for every web address that came from the deepdarkCTI
 * catalog.
 *
 * Catalog entries are activated automatically, so a bad or compromised upstream
 * commit must not be able to point the worker at an internal service. A
 * clearweb address is used only when it is `https:` and its host resolves to
 * public addresses only — checked before the request, enforced again at connect
 * time through the socket's own `lookup` (so a DNS answer that changes between
 * the check and the connection cannot slip through), and re-checked on every
 * redirect hop. `.onion` addresses are never fetched from here at all: they go
 * through the Tor client or nowhere.
 */

const blocked = new BlockList();
for (const [net, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
    ['::', 128], ['::1', 128], ['fe80::', 10], ['fc00::', 7], ['ff00::', 8], ['2001:db8::', 32], ['64:ff9b::', 96], ['100::', 64],
]) blocked.addSubnet(net, prefix, 'ipv6');

const MAX_REDIRECTS = 3;

/** Whether an IP address is a public, routable one. @param {string} ip */
export function isPublicAddress(ip) {
    const text = String(ip ?? '').replace(/^\[|\]$/g, '');
    const family = isIP(text);
    if (family === 4) return !blocked.check(text, 'ipv4');
    if (family === 6) {
        const mapped = text.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
        if (mapped) return isPublicAddress(mapped[1]);
        return !blocked.check(text, 'ipv6');
    }
    return false;
}

const defaultLookup = hostname => dnsLookup(hostname, { all: true, verbatim: true });

/**
 * @param {string} url
 * @param {{ lookup?: (hostname: string) => Promise<Array<{ address: string }>> }} [options]
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 */
export async function checkClearwebUrl(url, { lookup = defaultLookup } = {}) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return { ok: false, reason: 'not a valid URL' };
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host.endsWith('.onion')) return { ok: false, reason: 'onion address: only reachable through Tor' };
    if (parsed.protocol !== 'https:') return { ok: false, reason: 'only https addresses are fetched' };
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
        return { ok: false, reason: 'internal host name' };
    }
    if (isIP(host)) {
        return isPublicAddress(host) ? { ok: true } : { ok: false, reason: 'private or internal address' };
    }
    let answers;
    try {
        answers = await lookup(host);
    } catch {
        return { ok: false, reason: 'host does not resolve' };
    }
    if (!answers?.length) return { ok: false, reason: 'host does not resolve' };
    if (answers.some(a => !isPublicAddress(a.address))) return { ok: false, reason: 'resolves to a private or internal address' };
    return { ok: true };
}

/** A socket `lookup` that refuses to connect anywhere non-public. */
function guardedSocketLookup(hostname, options, callback) {
    defaultLookup(hostname)
        .then(answers => {
            const bad = answers.find(a => !isPublicAddress(a.address));
            if (bad || answers.length === 0) return callback(new Error(`refused: ${hostname} resolves to a non-public address`));
            const pick = answers[0];
            if (options?.all) return callback(null, answers);
            return callback(null, pick.address, pick.family);
        })
        .catch(callback);
}

/** The default transport: one https GET, body capped, no redirect following. */
function httpsTransport(url, { timeoutMs, maxBytes, headers }) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { headers, lookup: guardedSocketLookup, timeout: timeoutMs }, res => {
            const chunks = [];
            let size = 0;
            res.on('data', chunk => {
                size += chunk.length;
                if (size > maxBytes) {
                    req.destroy();
                    reject(new Error(`body larger than ${maxBytes} bytes`));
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

/**
 * GET a catalog-supplied clearweb address under the guard.
 *
 * @param {string} url
 * @param {{ maxBytes?: number, timeoutMs?: number, headers?: object, lookup?: Function, transport?: Function }} [options]
 * @returns {Promise<{ status: number, contentType: string|null, body: string }>}
 * @throws when the address or any redirect target is refused, after too many redirects, or on a transport error
 */
export async function guardedFetch(url, { maxBytes = 2 * 1024 * 1024, timeoutMs = 20000, headers = {}, lookup = defaultLookup, transport = httpsTransport } = {}) {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const verdict = await checkClearwebUrl(current, { lookup });
        if (!verdict.ok) throw new Error(`refused ${current}: ${verdict.reason}`);

        const res = await transport(current, { timeoutMs, maxBytes, headers: { 'User-Agent': USER_AGENT, ...headers } });
        if (res.status >= 300 && res.status < 400 && res.headers?.location) {
            current = new URL(res.headers.location, current).toString();
            continue;
        }
        return { status: res.status, contentType: res.headers?.['content-type'] ?? null, body: res.body };
    }
    throw new Error(`too many redirects from ${url}`);
}
