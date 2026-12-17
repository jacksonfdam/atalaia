import { query, queryAll, withTransaction } from '../db/pool.js';

/**
 * Persistence for the deepdarkCTI catalog, its per-category refresh state, and
 * the rotation cursor of the dark-web sources that read it.
 *
 * @typedef {object} CatalogEntryRow
 * @property {number} id
 * @property {string} category
 * @property {string} name
 * @property {string} url
 * @property {string|null} host
 * @property {boolean} isOnion
 * @property {'ONLINE'|'OFFLINE'|'UNKNOWN'} status
 * @property {string|null} rssUrl
 * @property {object} extra
 * @property {string|null} guardRejection
 * @property {boolean} removed
 * @property {string} firstSeen
 * @property {string} lastSeen
 */

function toRow(r) {
    return {
        id: Number(r.id),
        category: r.category,
        name: r.name,
        url: r.url,
        host: r.host,
        isOnion: r.is_onion,
        status: r.status,
        rssUrl: r.rss_url,
        extra: r.extra ?? {},
        guardRejection: r.guard_rejection,
        removed: r.removed,
        firstSeen: r.first_seen,
        lastSeen: r.last_seen,
    };
}

/**
 * Replace one category's live rows with the parsed entries. New rows are added,
 * existing ones updated (and revived if they had been removed), and rows no
 * longer upstream are marked removed. An empty list changes nothing — the caller
 * records the category as EMPTY instead of wiping it.
 *
 * @param {string} category
 * @param {Array<import('./deepdarkCatalog.js').CatalogEntry & { guardRejection?: string|null }>} entries
 * @param {{ commit?: string|null }} [meta]
 * @returns {Promise<{ added: number, updated: number, removed: number }>}
 */
export async function upsertCategory(category, entries, { commit = null } = {}) {
    if (!Array.isArray(entries) || entries.length === 0) return { added: 0, updated: 0, removed: 0 };

    // One row per url: the lists occasionally repeat an address.
    const unique = [...new Map(entries.map(e => [e.url, e])).values()];

    return withTransaction(async client => {
        const upserted = await query(
            `INSERT INTO darkweb_catalog_entries
                    (category, name, url, host, is_onion, status, rss_url, extra, guard_rejection, source_commit)
             SELECT @category, u.name, u.url, u.host, u.is_onion, u.status, u.rss_url, u.extra, u.guard_rejection, @commit
               FROM jsonb_to_recordset(@rows::jsonb) AS u(
                    name text, url text, host text, is_onion boolean, status text,
                    rss_url text, extra jsonb, guard_rejection text)
             ON CONFLICT (category, url) DO UPDATE SET
                    name = EXCLUDED.name, host = EXCLUDED.host, is_onion = EXCLUDED.is_onion,
                    status = EXCLUDED.status, rss_url = EXCLUDED.rss_url, extra = EXCLUDED.extra,
                    guard_rejection = EXCLUDED.guard_rejection, source_commit = EXCLUDED.source_commit,
                    removed = false, last_seen = now()
             RETURNING (xmax = 0) AS inserted`,
            {
                category,
                commit,
                rows: JSON.stringify(unique.map(e => ({
                    name: e.name,
                    url: e.url,
                    host: e.host ?? null,
                    is_onion: Boolean(e.isOnion),
                    status: e.status ?? 'UNKNOWN',
                    rss_url: e.rssUrl ?? null,
                    extra: e.extra ?? {},
                    guard_rejection: e.guardRejection ?? null,
                }))),
            },
            client
        );
        const removed = await query(
            `UPDATE darkweb_catalog_entries SET removed = true
              WHERE category = @category AND NOT removed AND NOT (url = ANY(@urls))`,
            { category, urls: unique.map(e => e.url) },
            client
        );
        const added = upserted.rows.filter(r => r.inserted).length;
        return { added, updated: upserted.rows.length - added, removed: removed.rowCount };
    });
}

/**
 * @param {{ category?: string, status?: string, onion?: boolean, includeRemoved?: boolean }} [filter]
 * @returns {Promise<CatalogEntryRow[]>}
 */
export async function listEntries({ category = null, status = null, onion = null, includeRemoved = false } = {}) {
    const clauses = [];
    const params = {};
    if (!includeRemoved) clauses.push('NOT removed');
    if (category) { clauses.push('category = @category'); params.category = category; }
    if (status) { clauses.push('status = @status'); params.status = status; }
    if (onion !== null && onion !== undefined) { clauses.push('is_onion = @onion'); params.onion = Boolean(onion); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(`SELECT * FROM darkweb_catalog_entries ${where} ORDER BY category, name`, params);
    return rows.map(toRow);
}

/**
 * @param {string} category
 * @param {{ state: 'ok'|'EMPTY'|'failed', etag?: string|null, error?: string|null }} outcome
 */
export async function recordCategoryState(category, { state, etag = undefined, error = null }) {
    await query(
        `INSERT INTO darkweb_catalog_state (category, state, etag, error, refreshed_at)
         VALUES (@category, @state, @etag, @error, now())
         ON CONFLICT (category) DO UPDATE SET
                state = EXCLUDED.state,
                etag = COALESCE(EXCLUDED.etag, darkweb_catalog_state.etag),
                error = EXCLUDED.error,
                refreshed_at = now()`,
        { category, state, etag: etag ?? null, error }
    );
}

/** @returns {Promise<Array<{ category: string, state: string, etag: string|null, error: string|null, refreshedAt: string }>>} */
export async function categoryState() {
    const rows = await queryAll('SELECT * FROM darkweb_catalog_state ORDER BY category');
    return rows.map(r => ({ category: r.category, state: r.state, etag: r.etag, error: r.error, refreshedAt: r.refreshed_at }));
}

/**
 * The catalog category of each known host — how a dark-web result is labelled
 * ("known market"). Hosts the catalog does not list are absent.
 * @param {string[]} hosts
 * @returns {Promise<Record<string, string>>}
 */
export async function hostLabels(hosts) {
    const list = [...new Set((hosts ?? []).filter(Boolean).map(h => h.toLowerCase()))];
    if (list.length === 0) return {};
    const rows = await queryAll(
        `SELECT DISTINCT ON (host) host, category FROM darkweb_catalog_entries
          WHERE NOT removed AND host = ANY(@hosts) ORDER BY host, category`,
        { hosts: list }
    );
    return Object.fromEntries(rows.map(r => [r.host, r.category]));
}

/**
 * When each unit of a kind last ran.
 * @param {'search'|'leaksite'} kind
 * @returns {Promise<Map<string, Date>>}
 */
export async function loadCursor(kind) {
    const rows = await queryAll('SELECT unit_key, last_run_at FROM darkweb_scan_cursor WHERE kind = @kind', { kind });
    return new Map(rows.map(r => [r.unit_key, new Date(r.last_run_at)]));
}

/** @param {'search'|'leaksite'} kind @param {string[]} unitKeys */
export async function stampUnits(kind, unitKeys) {
    if (!Array.isArray(unitKeys) || unitKeys.length === 0) return;
    await query(
        `INSERT INTO darkweb_scan_cursor (kind, unit_key, last_run_at)
         SELECT @kind, k, now() FROM unnest(@keys::text[]) AS k
         ON CONFLICT (kind, unit_key) DO UPDATE SET last_run_at = now()`,
        { kind, keys: unitKeys }
    );
}
