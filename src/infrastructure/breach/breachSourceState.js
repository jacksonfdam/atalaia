import { query, queryAll } from '../db/pool.js';
import logger from '../logger.js';

/**
 * Operator overrides for a breach source's registry default on/off state.
 * The exact shape as feedState: only changed rows are stored, so revising a
 * default in code still reaches existing installations.
 */

/** @returns {Promise<Map<string, { enabled: boolean, updatedAt: string, updatedBy: string|null }>>} */
export async function listOverrides() {
    try {
        const rows = await queryAll('SELECT name, enabled, updated_at, updated_by FROM breach_source_state');
        return new Map(
            rows.map(row => [
                row.name,
                { enabled: row.enabled, updatedAt: row.updated_at, updatedBy: row.updated_by },
            ])
        );
    } catch (err) {
        logger.warn({ err }, 'Failed to read breach source overrides, falling back to registry defaults');
        return new Map();
    }
}

/**
 * @param {string} name
 * @param {boolean} enabled
 * @param {string} [changedBy]
 */
export async function setEnabled(name, enabled, changedBy) {
    await query(
        `INSERT INTO breach_source_state (name, enabled, updated_at, updated_by)
         VALUES (@name, @enabled, now(), @changedBy)
         ON CONFLICT (name) DO UPDATE SET
            enabled = excluded.enabled,
            updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`,
        { name, enabled: Boolean(enabled), changedBy: changedBy ?? null }
    );
    logger.info({ source: name, enabled, changedBy }, 'Breach source state changed');
}

/** Drop the override so the source follows the registry default again. */
export async function clearOverride(name) {
    await query('DELETE FROM breach_source_state WHERE name = @name', { name });
    logger.info({ source: name }, 'Breach source override cleared');
}

/**
 * Record how a source's collection run ended, replacing the previous outcome.
 * @param {string} name
 * @param {{ state: 'ok'|'EMPTY'|'failed', items?: number, error?: string|null }} outcome
 */
export async function recordRun(name, { state, items = 0, error = null }) {
    await query(
        `INSERT INTO breach_source_runs (name, state, items, error, ran_at)
         VALUES (@name, @state, @items, @error, now())
         ON CONFLICT (name) DO UPDATE SET
            state = excluded.state,
            items = excluded.items,
            error = excluded.error,
            ran_at = excluded.ran_at`,
        { name, state, items, error }
    );
}

/** @returns {Promise<Map<string, { state: string, items: number, error: string|null, ranAt: string }>>} */
export async function listRuns() {
    try {
        const rows = await queryAll('SELECT name, state, items, error, ran_at FROM breach_source_runs');
        return new Map(
            rows.map(row => [row.name, { state: row.state, items: row.items, error: row.error, ranAt: row.ran_at }])
        );
    } catch (err) {
        // An un-migrated database reads as "never run", never as healthy.
        logger.warn({ err }, 'Failed to read breach source run outcomes');
        return new Map();
    }
}
