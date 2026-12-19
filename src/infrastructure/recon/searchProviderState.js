import { query, queryAll } from '../db/pool.js';
import logger from '../logger.js';

/**
 * Operator overrides for a search provider's — or an attack-surface source's —
 * registry default on/off state (the two registries' names never collide).
 * The same shape as breach_source_state / feed_state: only changed rows are
 * stored, so revising a default in code still reaches existing installations.
 */

/** @returns {Promise<Map<string, { enabled: boolean, updatedAt: string, updatedBy: string|null }>>} */
export async function listOverrides() {
    try {
        const rows = await queryAll('SELECT name, enabled, updated_at, updated_by FROM search_provider_state');
        return new Map(
            rows.map(row => [
                row.name,
                { enabled: row.enabled, updatedAt: row.updated_at, updatedBy: row.updated_by },
            ])
        );
    } catch (err) {
        logger.warn({ err }, 'Failed to read search provider overrides, falling back to registry defaults');
        return new Map();
    }
}

/** @param {string} name @param {boolean} enabled @param {string} [changedBy] */
export async function setEnabled(name, enabled, changedBy) {
    await query(
        `INSERT INTO search_provider_state (name, enabled, updated_at, updated_by)
         VALUES (@name, @enabled, now(), @changedBy)
         ON CONFLICT (name) DO UPDATE SET
            enabled = excluded.enabled,
            updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`,
        { name, enabled: Boolean(enabled), changedBy: changedBy ?? null }
    );
    logger.info({ provider: name, enabled, changedBy }, 'Search provider state changed');
}

/** Drop the override so the provider follows the registry default again. */
export async function clearOverride(name) {
    await query('DELETE FROM search_provider_state WHERE name = @name', { name });
    logger.info({ provider: name }, 'Search provider override cleared');
}
