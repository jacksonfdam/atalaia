import http from 'node:http';
import https from 'node:https';
import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import { isPublicIPv4 } from '../surface/hosts.js';

/**
 * The opt-in HTTP proof for the takeover check: one GET to one of the
 * operator's own subdomains, to read whether a takeover-prone provider answers
 * "this resource does not exist". It is the only place the checks send a request
 * to a host, so it is guarded:
 *
 *  - the name is resolved once; if ANY address is not public the probe refuses
 *    (a subdomain can be pointed at an internal address);
 *  - the request then connects to **that validated address**, never resolving the
 *    name again, so DNS cannot rebind between the check and the connection;
 *  - https first (certificate errors tolerated: only a public error page is read
 *    and nothing sensitive is sent), then http; one GET to `/`; redirects are
 *    not followed; 8 s timeout; at most 100 KB of body.
 */

const TIMEOUT_MS = 8_000;
const MAX_BYTES = 100 * 1024;
const USER_AGENT = 'Atalaia-ReconChecks/1 (owned-domain check)';

/** @param {string} ip */
export function isPublicAddress(ip) {
    const family = isIP(ip);
    if (family === 4) return isPublicIPv4(ip) && Number(ip.split('.')[0]) < 224;
    if (family !== 6) return false;
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
    if (mapped) return isPublicAddress(mapped[1]);
    if (lower === '::' || lower === '::1') return false;
    if (/^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || /^ff/.test(lower)) return false;
    return true;
}

/**
 * One GET against a fixed address. Resolves { status, body } (body capped);
 * rejects on a connection error or a timeout. Never follows a redirect.
 */
export function defaultRequest({ scheme, host, address, family, port, path = '/', headers, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES }) {
    const client = scheme === 'https' ? https : http;
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            fn(value);
        };
        const req = client.request(
            {
                hostname: host,
                port: port ?? (scheme === 'https' ? 443 : 80),
                path,
                method: 'GET',
                headers,
                timeout: timeoutMs,
                agent: false,
                lookup: (_name, options, cb) => (options?.all ? cb(null, [{ address, family }]) : cb(null, address, family)),
                ...(scheme === 'https' ? { servername: host, rejectUnauthorized: false } : {}),
            },
            res => {
                const chunks = [];
                let size = 0;
                const done = () => finish(resolve, { status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
                res.on('data', chunk => {
                    const room = maxBytes - size;
                    if (room > 0) chunks.push(room < chunk.length ? chunk.subarray(0, room) : chunk);
                    size += chunk.length;
                    if (size >= maxBytes) {
                        done();
                        res.destroy();
                    }
                });
                res.on('end', done);
                res.on('error', () => done());
            }
        );
        req.on('timeout', () => req.destroy(Object.assign(new Error('request timed out'), { code: 'ETIMEOUT' })));
        req.on('error', err => finish(reject, err));
        req.end();
    });
}

/**
 * @param {{ lookup?: (host: string) => Promise<Array<{ address: string, family: number }>>,
 *           request?: typeof defaultRequest }} [deps]
 * @returns {(host: string, provider: { signature: string }) => Promise<{ matched: boolean, status: number } | null>}
 *   null = the probe did not run (refused, unresolvable, or unreachable): the caller treats that as unknown.
 */
export function createProbe({ lookup = host => dns.lookup(host, { all: true }), request = defaultRequest } = {}) {
    return async function probe(host, provider) {
        let addresses;
        try {
            addresses = await lookup(host);
        } catch {
            return null;
        }
        if (!addresses?.length || !addresses.every(a => isPublicAddress(a.address))) return null;
        const { address, family } = addresses[0];

        for (const scheme of ['https', 'http']) {
            try {
                const { status, body } = await request({
                    scheme,
                    host,
                    address,
                    family,
                    path: '/',
                    headers: { 'User-Agent': USER_AGENT },
                    timeoutMs: TIMEOUT_MS,
                    maxBytes: MAX_BYTES,
                });
                return { matched: String(body ?? '').slice(0, MAX_BYTES).includes(provider.signature), status };
            } catch {
                // try the next scheme
            }
        }
        return null;
    };
}
