import { requestJson } from '../providers/searchHttp.js';

/**
 * crt.sh — a public search over Certificate Transparency logs.
 *
 * Every publicly trusted certificate is logged, so the names on the
 * certificates issued for a domain are a passive map of its subdomains, and
 * the unexpired certificates themselves are worth watching (a new one issued
 * by an unexpected CA is a classic sign of a takeover). Nothing is sent to the
 * domain: the only request goes to crt.sh, and it carries the domain name.
 */

// crt.sh is slow on a large domain; a CT query is not interactive.
const TIMEOUT_MS = 60_000;
const MAX_SUBDOMAINS = 1000;
const MAX_CERTIFICATES = 200;
const NAMES_KEPT = 20;
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export const kinds = ['subdomain', 'certificate'];

/** The certificate's names, lower-cased, wildcards reduced to the name they cover. */
function namesOf(row) {
    return String(`${row.name_value ?? ''}\n${row.common_name ?? ''}`)
        .split(/\s+/)
        .map(name => name.trim().toLowerCase().replace(/^\*\./, ''))
        .filter(Boolean);
}

/**
 * Turn crt.sh rows into surface items. Pure, for the tests.
 * @param {string} domain
 * @param {Array<object>} rows
 * @param {{ now?: Date }} [options]
 * @returns {Array<{ kind: string, value: string, details: object }>}
 */
export function parseCertificates(domain, rows, { now = new Date() } = {}) {
    const apex = domain.toLowerCase();
    const inScope = name => name !== apex && name.endsWith(`.${apex}`) && HOSTNAME.test(name);

    const subdomains = new Set();
    const certificates = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
        const names = namesOf(row);
        for (const name of names) if (inScope(name)) subdomains.add(name);

        const notAfter = row.not_after ? new Date(`${row.not_after}Z`.replace(/ZZ$/, 'Z')) : null;
        if (!row.serial_number || (notAfter && notAfter <= now)) continue;
        const serial = String(row.serial_number).toLowerCase();
        if (certificates.has(serial)) continue;
        certificates.set(serial, {
            kind: 'certificate',
            value: serial,
            details: {
                issuer: row.issuer_name ?? null,
                commonName: row.common_name ?? null,
                notBefore: row.not_before ?? null,
                notAfter: row.not_after ?? null,
                names: [...new Set(names)].slice(0, NAMES_KEPT),
                crtShId: row.id ?? null,
            },
        });
    }

    const newestFirst = [...certificates.values()].sort((a, b) =>
        String(b.details.notBefore ?? '').localeCompare(String(a.details.notBefore ?? ''))
    );
    return [
        ...[...subdomains].sort().slice(0, MAX_SUBDOMAINS).map(name => ({ kind: 'subdomain', value: name, details: {} })),
        ...newestFirst.slice(0, MAX_CERTIFICATES),
    ];
}

/**
 * @param {{ value: string }} asset - an owned domain
 * @param {{ fetchJson?: typeof requestJson }} [deps]
 */
export async function collect(asset, { fetchJson = requestJson } = {}) {
    const url = `https://crt.sh/?q=${encodeURIComponent(`%.${asset.value}`)}&output=json&exclude=expired&deduplicate=Y`;
    const rows = await fetchJson('crt.sh', url, { timeoutMs: TIMEOUT_MS });
    return parseCertificates(asset.value, rows);
}
