import { requestJson } from '../providers/searchHttp.js';
import { HOSTNAME } from './ctCommon.js';

/**
 * RDAP — the registry's own record of a domain: who the registrar is, which
 * nameservers answer for it, its status flags and when it expires. A changed
 * nameserver set is how a domain gets hijacked, and an unnoticed expiry is how
 * it gets lost.
 *
 * Each fact becomes a surface item (so the existing added/removed history covers
 * it). Only those four facts are read. Contact entities (registrant, admin,
 * technical) are never looked at, so no personal data can be stored.
 *
 * The request goes to the domain's own registry, found through IANA's
 * bootstrap file, and carries the domain name. Nothing reaches the domain.
 *
 * A registry that redacts or omits a fact gives no data for that kind: the kind
 * is reported `unavailable`, which is neither an error nor an empty answer.
 */

const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';
const BOOTSTRAP_TTL_MS = 24 * 3_600_000;
const TIMEOUT_MS = 30_000;
const MAX_FACTS = 20;
const MAX_TEXT = 120;
const REDACTED = /redact/i;

export const kinds = ['registrar', 'nameserver', 'status', 'expiry'];

const unavailableAll = reason => ({ items: [], unavailable: Object.fromEntries(kinds.map(kind => [kind, reason])) });

/**
 * The RDAP base URLs for a domain's TLD, https first, each ending in `/`.
 * @param {string} domain
 * @param {{ services?: Array }} bootstrap  IANA's dns.json
 * @returns {string[]}
 */
export function baseUrlsFor(domain, bootstrap) {
    if (!Array.isArray(bootstrap?.services)) throw new Error('RDAP bootstrap is malformed');
    const tld = domain.toLowerCase().split('.').pop();
    const service = bootstrap.services.find(entry => Array.isArray(entry?.[0]) && entry[0].includes(tld));
    const urls = (Array.isArray(service?.[1]) ? service[1] : []).filter(url => typeof url === 'string' && /^https?:\/\//.test(url));
    return urls
        .map(url => (url.endsWith('/') ? url : `${url}/`))
        .sort((a, b) => Number(b.startsWith('https:')) - Number(a.startsWith('https:')));
}

let cached = null;

export function resetBootstrapCache() {
    cached = null;
}

/** IANA's bootstrap file, cached for 24 hours. A malformed or unreachable file throws. */
export async function loadBootstrap({ fetchJson = requestJson, now = new Date() } = {}) {
    if (cached && now.getTime() - cached.at < BOOTSTRAP_TTL_MS) return cached.value;
    const value = await fetchJson('IANA RDAP bootstrap', BOOTSTRAP_URL, { timeoutMs: TIMEOUT_MS });
    if (!Array.isArray(value?.services)) throw new Error('RDAP bootstrap is malformed');
    cached = { at: now.getTime(), value };
    return value;
}

function registrarName(rdap) {
    const entity = (Array.isArray(rdap.entities) ? rdap.entities : []).find(e => Array.isArray(e?.roles) && e.roles.includes('registrar'));
    if (!entity) return null;
    const fn = Array.isArray(entity.vcardArray?.[1]) ? entity.vcardArray[1].find(field => field?.[0] === 'fn') : null;
    const name = typeof fn?.[3] === 'string' && fn[3].trim() ? fn[3] : entity.handle;
    return typeof name === 'string' && name.trim() && !REDACTED.test(name) ? name.trim().slice(0, MAX_TEXT) : null;
}

function expiryDate(rdap) {
    const event = (Array.isArray(rdap.events) ? rdap.events : []).find(e => e?.eventAction === 'expiration');
    const at = event?.eventDate ? new Date(event.eventDate) : null;
    return at && !Number.isNaN(at.getTime()) ? at.toISOString().slice(0, 10) : null;
}

/**
 * Turn an RDAP domain object into surface items plus the kinds it has no data
 * for. Pure, for the tests.
 * @param {string} domain
 * @param {object} rdap
 * @returns {{ items: Array<{ kind: string, value: string, details: object }>, unavailable: Record<string, string> }}
 */
export function parseDomain(domain, rdap) {
    if (!rdap || typeof rdap !== 'object') return unavailableAll('the registry returned no usable record');
    const items = [];
    const unavailable = {};
    const add = (kind, values) => {
        for (const value of [...new Set(values)].slice(0, MAX_FACTS)) items.push({ kind, value, details: {} });
    };

    const registrar = registrarName(rdap);
    if (registrar) add('registrar', [registrar]);
    else unavailable.registrar = 'the registry names no registrar';

    const nameservers = (Array.isArray(rdap.nameservers) ? rdap.nameservers : [])
        .map(ns => (typeof ns?.ldhName === 'string' ? ns.ldhName.trim().toLowerCase() : ''))
        .filter(name => HOSTNAME.test(name));
    if (nameservers.length > 0) add('nameserver', nameservers);
    else unavailable.nameserver = 'the registry lists no nameservers (redacted or none delegated)';

    const statuses = (Array.isArray(rdap.status) ? rdap.status : [])
        .filter(status => typeof status === 'string' && status.trim())
        .map(status => status.trim().slice(0, MAX_TEXT));
    if (statuses.length > 0) add('status', statuses);
    else unavailable.status = 'the registry lists no status';

    const expiry = expiryDate(rdap);
    if (expiry) add('expiry', [expiry]);
    else unavailable.expiry = 'the registry gives no valid expiration date';

    return { items, unavailable };
}

/**
 * @param {{ value: string }} asset - an owned domain, looked up as written (no parent mapping)
 * @param {{ fetchJson?: typeof requestJson, getBootstrap?: Function }} [deps]
 * @returns {Promise<{ items: Array, unavailable: Record<string, string> }>}
 */
export async function collect(asset, { fetchJson = requestJson, getBootstrap = loadBootstrap } = {}) {
    const name = String(asset.value).trim().toLowerCase();
    if (!HOSTNAME.test(name)) return unavailableAll('the asset is not a valid domain name');

    const bases = baseUrlsFor(name, await getBootstrap());
    if (bases.length === 0) return unavailableAll(`no RDAP server for .${name.split('.').pop()}`);

    let lastError = null;
    for (const base of bases) {
        try {
            const rdap = await fetchJson('RDAP', `${base}domain/${encodeURIComponent(name)}`, {
                headers: { Accept: 'application/rdap+json' },
                timeoutMs: TIMEOUT_MS,
            });
            return parseDomain(name, rdap);
        } catch (err) {
            if (/responded 404\b/.test(err.message)) {
                return unavailableAll('the registry has no record for this exact name; add the registered domain to watch its registration');
            }
            lastError = err;
        }
    }
    throw lastError;
}
