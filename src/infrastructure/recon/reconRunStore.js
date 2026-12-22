import { queryAll, queryOne } from '../db/pool.js';

/**
 * Recon runs — one row per dork scan or surface collection — so the console can
 * say when the last one ran and what is new since it.
 */

function toRun(row) {
    if (!row) return null;
    return {
        id: Number(row.id),
        kind: row.kind,
        status: row.status,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
        summary: row.summary ?? {},
        error: row.error ?? null,
    };
}

/** @param {'dork'|'surface'|'checks'} kind */
export async function startRun(kind) {
    return toRun(await queryOne('INSERT INTO recon_runs (kind) VALUES (@kind) RETURNING *', { kind }));
}

/**
 * @param {number} id
 * @param {{ status: 'ok'|'partial'|'failed', summary?: object, error?: string|null }} outcome
 */
export async function finishRun(id, { status, summary = {}, error = null }) {
    return toRun(
        await queryOne(
            `UPDATE recon_runs SET status = @status, summary = @summary::jsonb, error = @error, finished_at = now()
              WHERE id = @id RETURNING *`,
            { id, status, summary: JSON.stringify(summary), error }
        )
    );
}

/**
 * The latest finished runs of a kind, newest first. A run still going is not
 * "the last scan": comparing against it would call everything unchanged.
 * @param {'dork'|'surface'} kind
 * @param {{ limit?: number }} [options]
 */
export async function recentRuns(kind, { limit = 2 } = {}) {
    const rows = await queryAll(
        `SELECT * FROM recon_runs WHERE kind = @kind AND finished_at IS NOT NULL
          ORDER BY started_at DESC, id DESC LIMIT @limit`,
        { kind, limit }
    );
    return rows.map(toRun);
}

/** @param {'dork'|'surface'|'checks'} kind */
export async function latestRun(kind) {
    return (await recentRuns(kind, { limit: 1 }))[0] ?? null;
}
