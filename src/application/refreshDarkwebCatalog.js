import { CATALOG_CATEGORIES, CATALOG_RAW_BASE, parseCategory } from '../infrastructure/darkweb/deepdarkCatalog.js';
import * as catalogStore from '../infrastructure/darkweb/catalogStore.js';
import { checkClearwebUrl } from '../infrastructure/darkweb/catalogUrlGuard.js';
import { applyExploitRefs } from './applyExploitRefs.js';
import { USER_AGENT } from '../infrastructure/feeds/feedUtils.js';
import logger from '../infrastructure/logger.js';

/**
 * Refresh the deepdarkCTI catalog: one conditional GET per category file.
 *
 * Never destructive. An unchanged file (304) keeps its rows; a file that parses
 * to nothing is recorded EMPTY and keeps its rows; a file that cannot be read is
 * recorded failed and keeps its rows. Only a file that parses to rows replaces
 * the category, and even then a vanished row is marked removed, not deleted.
 *
 * The only clearweb addresses Atalaia ever fetches from the catalog are the
 * ransomware RSS feeds, so those are the ones run through the network guard
 * here; a refused feed keeps the reason on its row. (The guard runs again on
 * every fetch: a check at refresh time is a label, not a permission.)
 */

const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** GET one file from the catalog repository. @returns {Promise<{ status: number, etag: string|null, body?: string }>} */
async function fetchFromGitHub(file, { etag }) {
    const response = await globalThis.fetch(`${CATALOG_RAW_BASE}/${file}`, {
        headers: { 'User-Agent': USER_AGENT, ...(etag ? { 'If-None-Match': etag } : {}) },
        signal: AbortSignal.timeout(20000),
    });
    if (response.status === 304) return { status: 304, etag };
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.text();
    if (body.length > MAX_FILE_BYTES) throw new Error('file larger than expected');
    return { status: 200, etag: response.headers.get('etag'), body };
}

async function withGuard(entries, guard) {
    const out = [];
    for (const entry of entries) {
        let guardRejection = null;
        if (entry.rssUrl && !entry.rssUrl.includes('.onion')) {
            const verdict = await guard(entry.rssUrl);
            if (!verdict.ok) guardRejection = verdict.reason;
        }
        out.push({ ...entry, guardRejection });
    }
    return out;
}

/**
 * @param {{ onProgress?: Function, fetchFile?: Function, store?: object, guard?: Function }} [options]
 * @returns {Promise<{ categories: Array<{ category: string, state: string, added?: number, updated?: number, removed?: number, error?: string }>, exploitRefs: { updated: number } }>}
 */
export async function refreshDarkwebCatalog({
    onProgress,
    fetchFile = fetchFromGitHub,
    store = catalogStore,
    guard = checkClearwebUrl,
    applyRefs = applyExploitRefs,
} = {}) {
    const etags = new Map((await store.categoryState()).map(s => [s.category, s.etag]));
    const categories = [];

    for (const { category, file } of CATALOG_CATEGORIES) {
        const etag = etags.get(category) ?? null;
        try {
            const res = await fetchFile(file, { etag });
            if (res.status === 304) {
                await store.recordCategoryState(category, { state: 'ok', etag });
                categories.push({ category, state: 'ok', added: 0, updated: 0, removed: 0 });
            } else {
                const parsed = parseCategory(category, res.body);
                if (parsed.length === 0) {
                    await store.recordCategoryState(category, { state: 'EMPTY', error: 'parsed no rows' });
                    categories.push({ category, state: 'EMPTY' });
                } else {
                    const counts = await store.upsertCategory(category, await withGuard(parsed, guard), { commit: res.etag });
                    await store.recordCategoryState(category, { state: 'ok', etag: res.etag });
                    categories.push({ category, state: 'ok', ...counts });
                }
            }
        } catch (err) {
            logger.warn({ err, category }, 'deepdarkCTI category could not be refreshed');
            await store.recordCategoryState(category, { state: 'failed', error: err.message });
            categories.push({ category, state: 'failed', error: err.message });
        }
        if (onProgress) await onProgress({ total: CATALOG_CATEGORIES.length, done: categories.length, current: category });
    }

    // From the stored rows, not just a changed file: a CVE Atalaia started
    // tracking since the last refresh gets its references too.
    let exploitRefs = { updated: 0 };
    try {
        exploitRefs = await applyRefs(await store.listEntries({ category: 'cve_most_exploited' }));
    } catch (err) {
        logger.warn({ err }, 'Public exploit references could not be applied');
    }

    return { categories, exploitRefs };
}

export default refreshDarkwebCatalog;
