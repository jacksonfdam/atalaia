import { requestJson } from '../providers/searchHttp.js';
import { resolveProviderKey } from '../searchProviderConfig.js';
import { resolveHosts, parseCpe } from './hosts.js';

/**
 * Shodan's host API, with the operator's own key: the open ports Shodan's scans
 * found on each public address behind an owned domain, with the product and
 * version on each. Passive: the lookup goes to Shodan, never to the address.
 * The key is encrypted at rest (SHODAN_API_KEY pins it).
 */

export const kinds = ['port', 'service'];

/**
 * One Shodan host answer as surface items. Pure, for the tests.
 * @param {string} ip
 * @param {string[]} hosts
 * @param {{ data?: Array<object>, vulns?: string[] }} host
 */
export function itemsFor(ip, hosts, host) {
    const items = [];
    for (const banner of host?.data ?? []) {
        if (!Number.isInteger(banner.port)) continue;
        items.push({
            kind: 'port',
            value: `${ip}:${banner.port}`,
            details: { ip, hosts, port: banner.port, transport: banner.transport ?? null, module: banner._shodan?.module ?? null },
        });
        const cpes = [...(banner.cpe23 ?? []), ...(banner.cpe ?? [])];
        if (cpes.length > 0) {
            for (const cpe of new Set(cpes)) {
                items.push({ kind: 'service', value: `${ip} ${cpe}`, details: { ip, hosts, port: banner.port, cpe, ...parseCpe(cpe) } });
            }
        } else if (banner.product) {
            items.push({
                kind: 'service',
                value: `${ip}:${banner.port} ${banner.product}`,
                details: { ip, hosts, port: banner.port, product: banner.product, version: banner.version ?? null },
            });
        }
    }
    return items;
}

/**
 * @param {{ value: string }} asset
 * @param {{ known?: Array<object>, fetchJson?: typeof requestJson, resolve?: typeof resolveHosts, apiKey?: string }} [context]
 */
export async function collect(asset, { known = [], fetchJson = requestJson, resolve = resolveHosts, apiKey } = {}) {
    const key = apiKey ?? (await resolveProviderKey('shodan')).apiKey;
    if (!key) throw new Error('No Shodan API key configured');
    const addresses = await resolve(asset, known);
    const items = [];
    for (const [ip, hosts] of addresses) {
        let host;
        try {
            host = await fetchJson('Shodan', `https://api.shodan.io/shodan/host/${ip}?key=${encodeURIComponent(key)}`);
        } catch (err) {
            if (/responded 404/.test(err.message)) continue; // Shodan has nothing on this address
            throw new Error(err.message.replace(key, '••••'));
        }
        items.push(...itemsFor(ip, hosts, host));
    }
    return items;
}
