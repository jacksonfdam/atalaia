import { promises as dns } from 'node:dns';

/**
 * The addresses behind an owned domain: the apex and the subdomains an earlier
 * source (Certificate Transparency) found, resolved through the system
 * resolver. An ordinary DNS lookup, the same one any visitor makes; nothing is
 * sent to the hosts themselves.
 */

export const MAX_HOSTS = 50;
export const MAX_ADDRESSES = 50;
const LOOKUP_TIMEOUT_MS = 5_000;

const PRIVATE = [/^10\./, /^127\./, /^169\.254\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./];

/** A private or reserved address is nobody's internet-facing surface, and asking a third party about it leaks your network layout. */
export function isPublicIPv4(ip) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !PRIVATE.some(re => re.test(ip));
}

function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('DNS lookup timed out')), ms); }),
    ]).finally(() => clearTimeout(timer));
}

/**
 * @param {{ value: string }} asset
 * @param {Array<{ kind: string, value: string }>} known - what earlier sources found this run
 * @param {{ resolve4?: (host: string) => Promise<string[]> }} [deps]
 * @returns {Promise<Map<string, string[]>>} public address → the hostnames that resolve to it
 */
export async function resolveHosts(asset, known = [], { resolve4 = host => dns.resolve4(host) } = {}) {
    const hosts = [asset.value, ...known.filter(i => i.kind === 'subdomain').map(i => i.value)].slice(0, MAX_HOSTS);
    const byAddress = new Map();
    for (const host of hosts) {
        let addresses = [];
        try {
            addresses = await withTimeout(resolve4(host), LOOKUP_TIMEOUT_MS);
        } catch {
            continue; // a name that no longer resolves has no address to look up
        }
        for (const ip of addresses) {
            if (!isPublicIPv4(ip)) continue;
            if (!byAddress.has(ip) && byAddress.size >= MAX_ADDRESSES) continue;
            byAddress.set(ip, [...(byAddress.get(ip) ?? []), host]);
        }
    }
    return byAddress;
}

/** "cpe:/a:nginx:nginx:1.18.0" or "cpe:2.3:a:nginx:nginx:1.18.0:..." → { vendor, product, version } */
export function parseCpe(cpe) {
    const parts = String(cpe).replace(/^cpe:2\.3:/, 'cpe:/').replace(/^cpe:\//, '').split(':');
    const [, vendor = null, product = null, version = null] = parts;
    const clean = v => (v && v !== '*' && v !== '-' ? v : null);
    return { vendor: clean(vendor), product: clean(product), version: clean(version) };
}
