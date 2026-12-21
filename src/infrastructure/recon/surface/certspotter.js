import { USER_AGENT } from '../../feeds/feedUtils.js';
import { resolveProviderKey } from '../searchProviderConfig.js';
import { SourceRateLimited } from './sourceErrors.js';
import { MAX_SUBDOMAINS, normaliseName, isSubdomainOf } from './ctCommon.js';

/**
 * Cert Spotter (SSLMate) — a second public search over Certificate Transparency
 * logs, so a crt.sh outage no longer blinds the subdomain list. Nothing is sent
 * to the domain: the only request goes to api.certspotter.com and carries the
 * domain name (and the key, when the operator set one).
 *
 * Subdomains only. Its `serial_number` was not checked against crt.sh's, and a
 * certificate identity two sources spell differently would show up as one
 * certificate removed and another added on every run, so no certificate items
 * are made here until that is verified.
 */

const API = 'https://api.certspotter.com/v1/issuances';
const TIMEOUT_MS = 60_000;
// Fail rather than return a partial list: a truncated source would read as removals.
export const MAX_PAGES = 10;

export const kinds = ['subdomain'];

/**
 * Turn issuances into subdomain items. Pure, for the tests. Expired issuances
 * add nothing (crt.sh is asked to exclude them too); a revoked certificate
 * still names a host that exists.
 * @param {string} domain
 * @param {Array<object>} issuances
 * @param {{ now?: Date }} [options]
 */
export function parseIssuances(domain, issuances, { now = new Date() } = {}) {
    const apex = domain.toLowerCase();
    const subdomains = new Set();
    for (const issuance of Array.isArray(issuances) ? issuances : []) {
        if (!issuance || typeof issuance !== 'object') continue;
        const notAfter = issuance.not_after ? new Date(issuance.not_after) : null;
        if (notAfter && notAfter <= now) continue;
        for (const name of Array.isArray(issuance.dns_names) ? issuance.dns_names : []) {
            const normalised = normaliseName(name);
            if (isSubdomainOf(apex, normalised)) subdomains.add(normalised);
        }
    }
    return [...subdomains].sort().slice(0, MAX_SUBDOMAINS).map(name => ({ kind: 'subdomain', value: name, details: {} }));
}

/** One GET with a timeout; status and Retry-After stay readable (requestJson hides them). */
async function defaultFetchPage(url, { apiKey }) {
    const response = await globalThis.fetch(url, {
        headers: {
            'User-Agent': USER_AGENT,
            Accept: 'application/json',
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return {
        status: response.status,
        retryAfter: response.headers.get('retry-after'),
        body: response.ok ? await response.json() : null,
    };
}

function retryAfterSeconds(header) {
    const seconds = Number(header);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/**
 * @param {{ value: string }} asset - an owned domain
 * @param {{ fetchPage?: Function, resolveKey?: Function, now?: Date }} [deps]
 */
export async function collect(asset, { fetchPage = defaultFetchPage, resolveKey = resolveProviderKey, now = new Date() } = {}) {
    const { apiKey } = await resolveKey('certspotter');
    const base = `${API}?domain=${encodeURIComponent(asset.value)}&include_subdomains=true&expand=dns_names`;

    const issuances = [];
    let after = null;
    for (let pageNumber = 1; ; pageNumber += 1) {
        if (pageNumber > MAX_PAGES) {
            throw new Error(`Cert Spotter has more than ${MAX_PAGES} pages of issuances for ${asset.value}; not using a partial list`);
        }
        const url = after === null ? base : `${base}&after=${encodeURIComponent(after)}`;
        const { status, retryAfter, body } = await fetchPage(url, { apiKey });
        if (status < 200 || status >= 300) {
            const message = `Cert Spotter responded ${status}`;
            if (status === 429 || retryAfter !== null) {
                throw new SourceRateLimited(message, { retryAfterSeconds: retryAfterSeconds(retryAfter) });
            }
            throw new Error(message);
        }
        if (!Array.isArray(body)) throw new Error('Cert Spotter returned an unexpected response');
        if (body.length === 0) break;
        issuances.push(...body);
        after = body[body.length - 1]?.id;
        if (after === undefined || after === null) throw new Error('Cert Spotter returned an issuance without an id');
    }
    return parseIssuances(asset.value, issuances, { now });
}
