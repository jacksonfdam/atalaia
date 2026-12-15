import { classifyDorkSeverity } from './classifyDorkSeverity.js';

/**
 * Turn a provider's result rows into proto findings for one asset × template.
 *
 * There is no breach-style content matcher here: the query already encodes the
 * match, so each row is a candidate hit. Two rules apply:
 *
 *  - Off-domain filter (the one correctness gate): a row whose host is not the
 *    queried domain or a subdomain of it is dropped, never recorded. A
 *    low-fidelity provider can widen a query and return off-domain rows;
 *    recording them would claim certainty Atalaia does not have.
 *  - Verdict by fidelity: a high-fidelity provider ran the dork intact, so an
 *    on-domain row is a `match`; a lower-fidelity provider ran it degraded, so
 *    the row is `unverified` with a reason — surfaced, never counted as confirmed.
 *
 * Pure: no I/O, so it can be reasoned about and tested on its own.
 *
 * @param {{ asset: {id, value}, template: {id, category}, rows: Array<{url,title?,snippet?}>, provider: {name, fidelity} }} params
 * @returns {Array<object>} proto findings
 */
export function evaluateDorkResults({ asset, template, rows, provider }) {
    const domain = String(asset.value ?? '').toLowerCase();
    const confirmed = provider.fidelity === 'high';
    const severity = classifyDorkSeverity({ category: template.category });

    const findings = [];
    for (const row of rows ?? []) {
        if (!onDomain(row.url, domain)) continue;
        findings.push({
            assetId: asset.id,
            assetValue: asset.value,
            templateId: template.id,
            category: template.category,
            provider: provider.name,
            url: row.url,
            title: row.title ?? null,
            snippet: row.snippet ?? null,
            verdict: confirmed ? 'match' : 'unverified',
            reason: confirmed ? null : `${provider.name} runs dork operators degraded`,
            severity,
        });
    }
    return findings;
}

/** Whether a URL's host is the domain or a subdomain of it. Unparseable → false. */
function onDomain(url, domain) {
    let host;
    try {
        host = new URL(url).hostname.toLowerCase();
    } catch {
        return false;
    }
    return host === domain || host.endsWith(`.${domain}`);
}
