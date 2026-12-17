import { parseAssetList } from './parseAssetList.js';
import { AssetKind } from '../domain/enums/AssetKind.js';

/** One checklist is one URL per dork per domain; this keeps a paste from becoming thousands. */
export const MAX_DOMAINS = 100;

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * A domain as a person pastes it: `https://www.Example.com:8443/path`,
 * `*.example.com`, `example.com.`. Reduced to the host, lowercased. `www.` is
 * kept — it is a different `site:` scope from the apex.
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeDomain(raw) {
    return String(raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
        .replace(/^\*\./, '')
        .replace(/[/?#].*$/, '')
        .replace(/:\d+$/, '')
        .replace(/\.$/, '');
}

/**
 * Turn a pasted list (newlines, commas, semicolons) or an array into valid,
 * de-duplicated domains. Entries that are not a hostname come back in `invalid`
 * rather than being dropped, so the operator sees what was refused.
 *
 * @param {string|string[]} input
 * @returns {{ domains: string[], invalid: string[] }}
 */
export function parseDomainList(input) {
    const text = Array.isArray(input) ? input.join('\n') : String(input ?? '');
    const domains = [];
    const invalid = [];
    const seen = new Set();

    for (const { value } of parseAssetList(text, AssetKind.DOMAIN)) {
        const domain = normalizeDomain(value);
        if (!HOST.test(domain)) {
            invalid.push(value);
        } else if (!seen.has(domain)) {
            seen.add(domain);
            domains.push(domain);
        }
    }
    return { domains, invalid };
}
