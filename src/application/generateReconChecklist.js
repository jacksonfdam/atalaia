import { scopeDork } from './reconQuery.js';

/**
 * Build a per-domain recon checklist from the catalog: every enabled template,
 * scoped to the domain, grouped by category, as clickable search URLs the
 * operator runs themselves.
 *
 * Pure and outbound-free — it only renders URLs, so it may take any domain the
 * operator types. (Active scanning, which makes the actual queries, is
 * restricted to the operator's own monitored assets; this is not.)
 *
 * A template that pins a foreign `site:` is kept in the list but marked skipped
 * (no URL), so the operator can see it exists without being handed an off-scope
 * query.
 *
 * Term templates are left out: they need an opted-in term asset and are
 * active-mode only (showing them per term would change this route).
 *
 * @param {string} domain
 * @param {Array<{ id, category, title, dork, enabled }>} templates
 * @returns {Array<{ category, items: Array<{ id, title, query, url, skipped, reason? }> }>}
 */
export function generateReconChecklist(domain, templates) {
    const groups = new Map();

    for (const t of templates) {
        if (t.enabled === false || t.target === 'term') continue;
        const { query, skipped, reason } = scopeDork(t.dork, domain);
        const item = {
            id: t.id,
            title: t.title,
            query,
            url: skipped ? null : `https://www.google.com/search?q=${encodeURIComponent(query)}`,
            skipped,
            ...(reason ? { reason } : {}),
        };
        if (!groups.has(t.category)) groups.set(t.category, []);
        groups.get(t.category).push(item);
    }

    return [...groups.entries()].map(([category, items]) => ({ category, items }));
}
