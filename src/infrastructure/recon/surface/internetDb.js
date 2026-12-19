import { requestJson } from '../providers/searchHttp.js';
import { resolveHosts, parseCpe } from './hosts.js';

/**
 * Shodan InternetDB — a free, keyless summary of what Shodan's own scans saw on
 * an address: open ports, CPEs, tags and known CVEs, refreshed weekly.
 *
 * Passive: Atalaia asks InternetDB about each public address behind an owned
 * domain and never connects to the address. InternetDB's terms make it free for
 * non-commercial use only; the source is off by default and the console says
 * so where it is switched on.
 */

export const kinds = ['port', 'service'];

/**
 * One InternetDB answer as surface items. Pure, for the tests.
 * @param {string} ip
 * @param {string[]} hosts - our hostnames that resolve to it
 * @param {{ ports?: number[], cpes?: string[], tags?: string[], vulns?: string[] }} data
 */
export function itemsFor(ip, hosts, data) {
    const ports = (data?.ports ?? []).filter(Number.isInteger);
    const shared = { ip, hosts, tags: data?.tags ?? [], vulns: (data?.vulns ?? []).slice(0, 50) };
    return [
        ...ports.map(port => ({ kind: 'port', value: `${ip}:${port}`, details: { ...shared, port } })),
        ...(data?.cpes ?? []).map(cpe => ({ kind: 'service', value: `${ip} ${cpe}`, details: { ip, hosts, cpe, ...parseCpe(cpe) } })),
    ];
}

/**
 * @param {{ value: string }} asset
 * @param {{ known?: Array<object>, fetchJson?: typeof requestJson, resolve?: typeof resolveHosts }} [context]
 */
export async function collect(asset, { known = [], fetchJson = requestJson, resolve = resolveHosts } = {}) {
    const addresses = await resolve(asset, known);
    const items = [];
    for (const [ip, hosts] of addresses) {
        let data;
        try {
            data = await fetchJson('InternetDB', `https://internetdb.shodan.io/${ip}`);
        } catch (err) {
            // 404 is InternetDB saying it has nothing on this address.
            if (/responded 404/.test(err.message)) continue;
            throw err;
        }
        items.push(...itemsFor(ip, hosts, data));
    }
    return items;
}
