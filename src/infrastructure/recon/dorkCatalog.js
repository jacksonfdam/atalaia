import { readFileSync } from 'node:fs';

/**
 * Access to the bundled dork catalog snapshot.
 *
 * The snapshot is read on call, not at import time (nothing built at import time
 * can read a file the test harness might not have set up yet). The curated
 * starter set ships with the code; replacing it with a fuller licensed snapshot
 * is an operator decision per the spec, and only this loader changes.
 */

const SEED_URL = new URL('./catalogData/seed.json', import.meta.url);
const LEAK_SITES_URL = new URL('./catalogData/leakSites.json', import.meta.url);

function readTemplates(url) {
    const raw = JSON.parse(readFileSync(url, 'utf8'));
    return Array.isArray(raw.templates) ? raw.templates : [];
}

/**
 * The seed templates, in the store's input shape: the domain catalog first
 * (target defaulted to 'domain'), then the leak-site term templates.
 * @returns {Array<{ source, externalId, category, title, dork, description, severityHint, tags, target }>}
 */
export function loadSeed() {
    const domain = readTemplates(SEED_URL).map(t => ({ ...t, target: t.target ?? 'domain' }));
    return [...domain, ...readTemplates(LEAK_SITES_URL)];
}
