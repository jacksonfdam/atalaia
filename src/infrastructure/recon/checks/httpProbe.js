import http from 'node:http';
import https from 'node:https';
import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';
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

/**
 * What may be probed is an allow-list, not a deny-list: IPv6 only inside global unicast
 * (2000::/3) minus the ranges that embed or tunnel another address (6to4, Teredo) or are
 * reserved for documentation; IPv4 only when public. Anything else, including NAT64
 * (64:ff9b::/96, which can spell 169.254.169.254) and every spelling of loopback, is refused.
 */
const IPV6_ALLOWED = new BlockList();
IPV6_ALLOWED.addSubnet('2000::', 3, 'ipv6');
const IPV6_REFUSED = new BlockList();
IPV6_REFUSED.addSubnet('2002::', 16, 'ipv6'); // 6to4
IPV6_REFUSED.addSubnet('2001::', 32, 'ipv6'); // Teredo
IPV6_REFUSED.addSubnet('2001:db8::', 32, 'ipv6'); // documentation
const IPV4_EXTRA_REFUSED = new BlockList();
IPV4_EXTRA_REFUSED.addSubnet('198.18.0.0', 15, 'ipv4'); // benchmarking
IPV4_EXTRA_REFUSED.addSubnet('192.0.0.0', 24, 'ipv4'); // IETF protocol assignments

/** @param {string} ip */
export function isPublicAddress(ip) {
    const family = isIP(ip);
    if (family === 4) return isPublicIPv4(ip) && Number(ip.split('.')[0]) < 224 && !IPV4_EXTRA_REFUSED.check(ip, 'ipv4');
    if (family !== 6) return false;
    // An IPv4-mapped address is judged as the IPv4 address it carries, in any spelling.
    const bytes = ipv6Bytes(ip);
    if (bytes && bytes.slice(0, 10).every(b => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
        return isPublicAddress(bytes.slice(12).join('.'));
    }
    return IPV6_ALLOWED.check(ip, 'ipv6') && !IPV6_REFUSED.check(ip, 'ipv6');
}

/** The 16 bytes of an IPv6 address in any textual form, or null. */
function ipv6Bytes(ip) {
    try {
        const host = new URL(`http://[${ip}]/`).hostname.slice(1, -1); // canonical, hex groups only
        const [head, tail = ''] = host.split('::');
        const groups = s => (s ? s.split(':').map(g => parseInt(g, 16)) : []);
        const h = groups(head);
        const t = groups(tail);
        const full = host.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill(0), ...t] : h;
        return full.flatMap(g => [g >> 8, g & 255]);
    } catch {
        return null;
    }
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
            clearTimeout(deadline);
            fn(value);
        };
        const deadline = setTimeout(() => req.destroy(Object.assign(new Error('request exceeded its total deadline'), { code: 'ETIMEOUT' })), timeoutMs);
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

        // A match on either scheme wins; otherwise the first answer stands, so an
        // https front page that hides the provider's page does not read as "fine".
        let answered = null;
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
                const matched = String(body ?? '').slice(0, MAX_BYTES).includes(provider.signature);
                if (matched) return { matched, status };
                answered ??= { matched, status };
            } catch {
                // try the next scheme
            }
        }
        return answered;
    };
}
