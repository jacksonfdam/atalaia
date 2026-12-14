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

/**
 * The seed templates, in the store's input shape.
 * @returns {Array<{ source, externalId, category, title, dork, description, severityHint, tags }>}
 */
export function loadSeed() {
    const raw = JSON.parse(readFileSync(SEED_URL, 'utf8'));
    return Array.isArray(raw.templates) ? raw.templates : [];
}
