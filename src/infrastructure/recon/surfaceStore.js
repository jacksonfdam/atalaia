import { queryAll, queryOne, withTransaction } from '../db/pool.js';

/**
 * The attack surface of each owned domain — subdomains, certificates, ports,
 * services — and its change history.
 *
 * A run reconciles one asset's kinds at a time: everything the sources returned
 * is upserted, and anything of those kinds not returned this run is marked
 * removed. The caller only reconciles a kind when every source for it answered,
 * so a source that failed never reads as "everything disappeared".
 *
 * A change to a domain's nameserver set owes an alert (`alert_owed`), recorded in
 * the same transaction as the change; the first nameserver observation is the
 * baseline and owes nothing. An expiry is warned about once (`alerted_at`).
 */

function toItem(row) {
    return {
        id: Number(row.id),
        assetId: Number(row.asset_id),
        kind: row.kind,
        value: row.value,
        source: row.source,
        details: row.details ?? {},
        firstSeenRunId: row.first_seen_run_id === null ? null : Number(row.first_seen_run_id),
        lastSeenRunId: row.last_seen_run_id === null ? null : Number(row.last_seen_run_id),
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
        removedAt: row.removed_at,
    };
}

function toChange(row) {
    return {
        id: Number(row.id),
        assetId: Number(row.asset_id),
        runId: row.run_id === null ? null : Number(row.run_id),
        kind: row.kind,
        value: row.value,
        change: row.change,
        at: row.at,
    };
}

/**
 * @param {{ assetId: number, runId: number, kinds: string[],
 *           items: Array<{ kind: string, value: string, source: string, details?: object }> }} input
 * @returns {Promise<{ added: Array<{kind:string,value:string}>, removed: Array<{kind:string,value:string}>, seen: number }>}
 */
export async function reconcileSurface({ assetId, runId, kinds, items }) {
    return withTransaction(async client => {
        // The baseline: a domain that has never had a nameserver item before this run.
        const hadNameservers = Boolean(
            await queryOne(
                `SELECT 1 AS present FROM recon_surface_items
                  WHERE asset_id = @assetId AND kind = 'nameserver' AND first_seen_run_id IS DISTINCT FROM @runId
                  LIMIT 1`,
                { assetId, runId },
                client
            )
        );
        const added = [];
        for (const item of items) {
            // New, or back after being removed: either way it appeared this run.
            const row = await queryOne(
                `INSERT INTO recon_surface_items (asset_id, kind, value, source, details, first_seen_run_id, last_seen_run_id)
                 VALUES (@assetId, @kind, @value, @source, @details::jsonb, @runId, @runId)
                 ON CONFLICT (asset_id, kind, value) DO UPDATE
                    SET last_seen_at = now(),
                        last_seen_run_id = @runId,
                        source = EXCLUDED.source,
                        details = EXCLUDED.details,
                        first_seen_run_id = CASE WHEN recon_surface_items.removed_at IS NULL
                                                 THEN recon_surface_items.first_seen_run_id ELSE @runId END,
                        removed_at = NULL
                 RETURNING (xmax = 0) AS inserted,
                           (first_seen_run_id = @runId) AS appeared`,
                {
                    assetId,
                    runId,
                    kind: item.kind,
                    value: item.value,
                    source: item.source,
                    details: JSON.stringify(item.details ?? {}),
                },
                client
            );
            if (row.inserted || row.appeared) added.push({ kind: item.kind, value: item.value });
        }

        const removed = await queryAll(
            `UPDATE recon_surface_items SET removed_at = now()
              WHERE asset_id = @assetId AND kind = ANY(@kinds) AND removed_at IS NULL
                AND last_seen_run_id IS DISTINCT FROM @runId
              RETURNING kind, value`,
            { assetId, kinds, runId },
            client
        );

        for (const [change, rows] of [['added', added], ['removed', removed]]) {
            for (const { kind, value } of rows) {
                await queryOne(
                    `INSERT INTO recon_surface_changes (asset_id, run_id, kind, value, change, alert_owed)
                     VALUES (@assetId, @runId, @kind, @value, @change, @owed) RETURNING id`,
                    { assetId, runId, kind, value, change, owed: kind === 'nameserver' && hadNameservers },
                    client
                );
            }
        }
        return { added, removed: removed.map(r => ({ kind: r.kind, value: r.value })), seen: items.length };
    });
}

/**
 * The surface as it stands, optionally with what has disappeared.
 * @param {{ assetId?: number|null, kind?: string|null, includeRemoved?: boolean }} [options]
 */
export async function listSurface({ assetId = null, kind = null, includeRemoved = false } = {}) {
    const clauses = [];
    const params = {};
    if (assetId !== null) { clauses.push('asset_id = @assetId'); params.assetId = assetId; }
    if (kind !== null) { clauses.push('kind = @kind'); params.kind = kind; }
    if (!includeRemoved) clauses.push('removed_at IS NULL');
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(
        `SELECT * FROM recon_surface_items ${where} ORDER BY asset_id, kind, value`,
        params
    );
    return rows.map(toItem);
}

/**
 * The change history, newest first.
 * @param {{ assetId?: number|null, runId?: number|null, limit?: number }} [options]
 */
export async function listChanges({ assetId = null, runId = null, change = null, excludeKinds = [], limit = 200 } = {}) {
    const clauses = [];
    const params = { limit };
    if (assetId !== null) { clauses.push('asset_id = @assetId'); params.assetId = assetId; }
    if (runId !== null) { clauses.push('run_id = @runId'); params.runId = runId; }
    if (change !== null) { clauses.push('change = @change'); params.change = change; }
    if (excludeKinds.length > 0) { clauses.push('kind <> ALL(@excludeKinds)'); params.excludeKinds = excludeKinds; }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(
        `SELECT * FROM recon_surface_changes ${where} ORDER BY at DESC, id DESC LIMIT @limit`,
        params
    );
    return rows.map(toChange);
}

const EXPIRY_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` to a UTC midnight timestamp, or null for anything that is not a real calendar date. */
function dayStart(text) {
    if (!EXPIRY_DATE.test(text)) return null;
    const at = Date.parse(`${text}T00:00:00Z`);
    return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== text ? null : at;
}

/**
 * The registration alerts that are owed, read from the database (never from
 * memory) so a restart between recording and sending loses nothing. Owned,
 * enabled domains only.
 *
 * Nameserver changes are grouped per domain and run. An expiry is owed once its
 * date is within `warnDays` (or past) and it has not been warned about.
 *
 * With `seenInRunId`, an expiry is owed only if that run confirmed it: when RDAP is
 * off, failing or redacting, the date on file may be stale (the domain may have been
 * renewed since) and must not alert.
 *
 * @param {{ warnDays: number, now?: Date, seenInRunId?: number }} options
 */
export async function owedSurfaceAlerts({ warnDays, now = new Date(), seenInRunId }) {
    const changeRows = await queryAll(
        `SELECT c.id, c.asset_id, c.run_id, c.value, c.change, a.value AS asset_value
           FROM recon_surface_changes c
           JOIN monitored_assets a ON a.id = c.asset_id
          WHERE c.alert_owed AND c.kind = 'nameserver'
            AND a.ownership = 'owned' AND a.enabled AND a.deleted_at IS NULL
          ORDER BY c.id`
    );
    const groups = new Map();
    for (const row of changeRows) {
        const key = `${row.asset_id}:${row.run_id}`;
        if (!groups.has(key)) {
            groups.set(key, {
                assetId: Number(row.asset_id),
                assetValue: row.asset_value,
                runId: row.run_id === null ? null : Number(row.run_id),
                added: [],
                removed: [],
                changeIds: [],
            });
        }
        const group = groups.get(key);
        (row.change === 'added' ? group.added : group.removed).push(row.value);
        group.changeIds.push(Number(row.id));
    }

    const expiryRows = await queryAll(
        `SELECT i.id, i.asset_id, i.value, a.value AS asset_value
           FROM recon_surface_items i
           JOIN monitored_assets a ON a.id = i.asset_id
          WHERE i.kind = 'expiry' AND i.removed_at IS NULL AND i.alerted_at IS NULL
            AND i.value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
            AND a.ownership = 'owned' AND a.enabled AND a.deleted_at IS NULL
            AND (@seenInRunId::bigint IS NULL OR i.last_seen_run_id = @seenInRunId::bigint)
          ORDER BY i.id`,
        { seenInRunId: seenInRunId ?? null }
    );
    const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
    const expiries = [];
    for (const row of expiryRows) {
        const at = dayStart(row.value);
        if (at === null) continue;
        const daysLeft = Math.round((at - today) / DAY_MS);
        if (daysLeft <= warnDays) {
            expiries.push({ itemId: Number(row.id), assetId: Number(row.asset_id), assetValue: row.asset_value, date: row.value, daysLeft });
        }
    }
    return { nameservers: [...groups.values()], expiries };
}

/**
 * Record that alerts were sent: the changes stop being owed, the expiry items
 * are marked as warned about.
 * @param {{ changeIds?: number[], itemIds?: number[] }} ids
 */
export async function clearSurfaceAlerts({ changeIds = [], itemIds = [] } = {}) {
    if (changeIds.length > 0) {
        await queryAll('UPDATE recon_surface_changes SET alert_owed = false WHERE id = ANY(@ids) RETURNING id', { ids: changeIds });
    }
    if (itemIds.length > 0) {
        await queryAll('UPDATE recon_surface_items SET alerted_at = now() WHERE id = ANY(@ids) RETURNING id', { ids: itemIds });
    }
}
