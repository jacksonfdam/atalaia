import { promises as dns } from 'node:dns';
import { getSetting as readSetting } from '../../settings.js';

/**
 * DNS for the recon checks, with the one distinction they depend on: a name
 * that does not exist (NXDOMAIN, a fact) is not a lookup that failed (SERVFAIL,
 * a timeout, a refused query — nothing is known). A check built on this can
 * clear a finding on a fact and never on a failure.
 *
 * Every lookup resolves to one of
 *   { status: 'ok', records }   the answer
 *   { status: 'nxdomain' }      the name does not exist
 *   { status: 'nodata' }        the name exists, with no record of this type
 *   { status: 'error', code }   the lookup failed; nothing is known
 *
 * The backend is injectable so tests never touch real DNS.
 */

const DEFAULT_TIMEOUT_MS = 5_000;

function defaultBackend(servers) {
    if (servers.length === 0) return dns;
    const resolver = new dns.Resolver();
    resolver.setServers(servers);
    return resolver;
}

function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error('DNS lookup timed out'), { code: 'ETIMEOUT' })), ms);
        }),
    ]).finally(() => clearTimeout(timer));
}

function classify(err) {
    if (err?.code === 'ENOTFOUND') return { status: 'nxdomain' };
    if (err?.code === 'ENODATA') return { status: 'nodata' };
    return { status: 'error', code: err?.code ?? 'EUNKNOWN' };
}

/**
 * @param {{ servers?: string[], timeoutMs?: number,
 *           backend?: { resolveCname: Function, resolveTxt: Function, resolveMx: Function, resolve4: Function } }} [options]
 */
export function createResolver({ servers = [], timeoutMs = DEFAULT_TIMEOUT_MS, backend = defaultBackend(servers) } = {}) {
    async function lookup(call, shape = records => records) {
        try {
            const records = await withTimeout(call(), timeoutMs);
            if (!Array.isArray(records) || records.length === 0) return { status: 'nodata' };
            return { status: 'ok', records: shape(records) };
        } catch (err) {
            return classify(err);
        }
    }
    return {
        cname: host => lookup(() => backend.resolveCname(host)),
        // A TXT record arrives as chunks of at most 255 bytes; one record is their concatenation.
        txt: host => lookup(() => backend.resolveTxt(host), records => records.map(chunks => chunks.join(''))),
        mx: host => lookup(() => backend.resolveMx(host)),
        a: host => lookup(() => backend.resolve4(host)),
    };
}

/**
 * The resolver the operator configured: `reconMonitor.checksResolvers`
 * (comma-separated addresses), or the system resolver when it is empty.
 * @param {{ getSetting?: (key: string) => Promise<unknown>, create?: (servers: string[]) => object }} [deps]
 */
export async function resolverFromSettings({ getSetting = readSetting, create = servers => createResolver({ servers }) } = {}) {
    const raw = await getSetting('reconMonitor.checksResolvers');
    const servers = String(raw ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    return create(servers);
}
