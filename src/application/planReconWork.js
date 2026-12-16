/**
 * Plan one recon run: which (template, asset[, domain]) work units to query.
 *
 * Units:
 *   - a `domain` template × each monitored domain (asset = the domain);
 *   - a leak-site `term` template (no `{domain}`) × each opted-in term;
 *   - an own-domain `term` template (`{domain}`) × each domain × each term
 *     (asset = the term, domain = the domain).
 *
 * The rotation cursor is per unit, not per template: one own-domain template can
 * cost more than a whole run's budget once the watchlist holds hundreds of terms,
 * so a per-template cursor would run the same few terms every time. Units are
 * taken never-scanned first, then oldest first, while the budget allows — each
 * unit costs one query per provider — and at least one unit always runs.
 *
 * Pure: no I/O.
 */

/**
 * The cursor key of a unit. A unit with no domain uses 0, matching the
 * dork_scan_cursor.domain_asset_id default.
 * @param {number|string} templateId
 * @param {number|string} assetId
 * @param {number|string|null} domainAssetId
 */
export function cursorKey(templateId, assetId, domainAssetId) {
    return `${templateId}:${assetId}:${domainAssetId ?? 0}`;
}

/**
 * @param {{ templates: Array<{id, target?, dork}>, domains: Array<{id, value}>, terms: Array<{id, value}>,
 *           cursor: Map<string,string>, providers: number, budget: number }} input
 * @returns {Array<{ template: object, asset: object, domain: object|null }>}
 */
export function planReconWork({ templates, domains, terms, cursor, providers, budget }) {
    const units = [];
    for (const template of templates) {
        if (template.target !== 'term') {
            for (const domain of domains) units.push({ template, asset: domain, domain: null });
        } else if (String(template.dork ?? '').includes('{domain}')) {
            for (const domain of domains) {
                for (const term of terms) units.push({ template, asset: term, domain });
            }
        } else {
            for (const term of terms) units.push({ template, asset: term, domain: null });
        }
    }

    const lastScanned = unit => cursor.get(cursorKey(unit.template.id, unit.asset.id, unit.domain?.id ?? null)) ?? null;
    const order = (a, b) => {
        const la = lastScanned(a);
        const lb = lastScanned(b);
        if (la !== lb) {
            if (la === null) return -1;
            if (lb === null) return 1;
            return Date.parse(la) - Date.parse(lb);
        }
        return (
            Number(a.template.id) - Number(b.template.id) ||
            Number(a.asset.id) - Number(b.asset.id) ||
            Number(a.domain?.id ?? 0) - Number(b.domain?.id ?? 0)
        );
    };

    const perUnit = Math.max(1, Number(providers) || 1);
    const maxUnits = Math.max(1, Math.floor((Number(budget) || 0) / perUnit));
    return units.sort(order).slice(0, maxUnits);
}
