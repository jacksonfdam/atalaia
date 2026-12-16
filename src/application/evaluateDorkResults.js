import { classifyDorkSeverity } from './classifyDorkSeverity.js';
import { termPhrase } from './reconQuery.js';

/**
 * Turn a provider's result rows into proto findings for one work unit.
 *
 * There is no breach-style content matcher here: the query already encodes the
 * match, so each row is a candidate hit. Two rules apply:
 *
 *  - Host filter (the one correctness gate): a row whose host is not where the
 *    query was aimed is dropped, never recorded. For a domain template, and an
 *    own-domain term template, that is the monitored domain (or a subdomain);
 *    for a leak-site term template it is the pinned leak site. A low-fidelity
 *    provider can widen a query and return other hosts; recording them would
 *    claim certainty Atalaia does not have.
 *  - Verdict by fidelity: a high-fidelity provider ran the dork intact, so an
 *    on-target row is a `match`; a lower-fidelity provider ran it degraded, so
 *    the row is `unverified` with a reason. A term hit also needs the term
 *    visible (case-insensitive) in the result's title or snippet; otherwise it
 *    is `unverified` — surfaced, never counted as confirmed.
 *
 * Pure: no I/O, so it can be reasoned about and tested on its own.
 *
 * @param {{ asset: {id, value}, template: {id, category, target?}, rows: Array<{url,title?,snippet?}>,
 *           provider: {name, fidelity}, domain?: string, pinnedHost?: string }} params
 *   `asset` is the asset the finding keys on — the term asset for a term template.
 * @returns {Array<object>} proto findings
 */
export function evaluateDorkResults({ asset, template, rows, provider, domain, pinnedHost }) {
    const isTerm = template.target === 'term';
    const targetHost = String((isTerm ? pinnedHost ?? domain : asset.value) ?? '').toLowerCase();
    const term = termPhrase(asset.value).toLowerCase();
    const confirmed = provider.fidelity === 'high';
    const severity = classifyDorkSeverity({ category: template.category });

    const findings = [];
    for (const row of rows ?? []) {
        if (!targetHost || !onDomain(row.url, targetHost)) continue;
        const { verdict, reason } = judge({ isTerm, confirmed, provider, row, term });
        findings.push({
            assetId: asset.id,
            assetValue: asset.value,
            templateId: template.id,
            category: template.category,
            provider: provider.name,
            url: row.url,
            title: row.title ?? null,
            snippet: row.snippet ?? null,
            verdict,
            reason,
            severity,
        });
    }
    return findings;
}

function judge({ isTerm, confirmed, provider, row, term }) {
    if (!confirmed) return { verdict: 'unverified', reason: `${provider.name} runs dork operators degraded` };
    if (isTerm) {
        const visible = `${row.title ?? ''} ${row.snippet ?? ''}`.toLowerCase().includes(term);
        if (!visible) return { verdict: 'unverified', reason: 'term not visible in result snippet' };
    }
    return { verdict: 'match', reason: null };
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
