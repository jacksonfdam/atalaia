import { queryAll, queryOne, withTransaction } from '../db/pool.js';

/**
 * The attack surface of each owned domain — subdomains, certificates, ports,
 * services — and its change history.
 *
 * A run reconciles one asset's kinds at a time: everything the sources returned
 * is upserted, and anything of those kinds not returned this run is marked
 * removed. The caller only reconciles a kind when every source for it answered,
 * so a source that failed never reads as "everything disappeared".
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
                    `INSERT INTO recon_surface_changes (asset_id, run_id, kind, value, change)
                     VALUES (@assetId, @runId, @kind, @value, @change) RETURNING id`,
                    { assetId, runId, kind, value, change },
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
export async function listChanges({ assetId = null, runId = null, limit = 200 } = {}) {
    const clauses = [];
    const params = { limit };
    if (assetId !== null) { clauses.push('asset_id = @assetId'); params.assetId = assetId; }
    if (runId !== null) { clauses.push('run_id = @runId'); params.runId = runId; }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(
        `SELECT * FROM recon_surface_changes ${where} ORDER BY at DESC, id DESC LIMIT @limit`,
        params
    );
    return rows.map(toChange);
}
