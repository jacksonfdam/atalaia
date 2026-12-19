import { query, queryOne, queryAll } from '../db/pool.js';
import { likePattern } from '../db/likePattern.js';

/**
 * Persistence for dark-web investigations. Rows come back with snake_case
 * columns and jsonb already parsed; scraped page text never reaches here.
 */

const PATCHABLE = new Set([
    'status', 'refined_query', 'engine_stats', 'results', 'selected', 'report_md',
    'pivots', 'model', 'started_at', 'finished_at', 'error',
]);
const JSONB = new Set(['engine_stats', 'results', 'selected', 'pivots']);

/**
 * @param {{ query: string, preset: string, customInstructions?: string|null, createdBy?: string|null }} input
 */
export async function create({ query: text, preset, customInstructions = null, createdBy = null }) {
    return queryOne(
        `INSERT INTO darkweb_investigations (query, preset, custom_instructions, created_by)
         VALUES (@text, @preset, @customInstructions, @createdBy)
         RETURNING *`,
        { text, preset, customInstructions, createdBy }
    );
}

/** @returns {Promise<object|null>} A live (not deleted) investigation */
export async function get(id) {
    return queryOne('SELECT * FROM darkweb_investigations WHERE id = @id AND deleted_at IS NULL', { id });
}

/** Newest first, without the report body. */
export async function list({ limit = 50 } = {}) {
    const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
    return queryAll(
        `SELECT id, query, preset, status, refined_query, model, created_by, created_at, started_at, finished_at, error,
                jsonb_array_length(results) AS result_count
           FROM darkweb_investigations
          WHERE deleted_at IS NULL
          ORDER BY created_at DESC, id DESC
          LIMIT @n`,
        { n }
    );
}

/**
 * Live investigations whose query contains the term, newest first, without
 * the report body.
 * @param {string} term
 * @param {{ limit?: number }} [options]
 */
export async function search(term, { limit = 10 } = {}) {
    return queryAll(
        `SELECT id, query, preset, status, created_at, finished_at, jsonb_array_length(results) AS result_count
           FROM darkweb_investigations
          WHERE deleted_at IS NULL AND query ILIKE @pattern ESCAPE '\\'
          ORDER BY created_at DESC, id DESC
          LIMIT @limit`,
        { pattern: likePattern(term), limit }
    );
}

/**
 * Patch named columns. An unknown column is a programming error, refused.
 * @param {number|string} id
 * @param {Record<string, unknown>} patch
 */
export async function update(id, patch) {
    const keys = Object.keys(patch ?? {});
    const unknown = keys.filter(k => !PATCHABLE.has(k));
    if (unknown.length) throw new Error(`Not an updatable investigation column: ${unknown.join(', ')}`);
    if (keys.length === 0) return get(id);

    const params = { id };
    const sets = keys.map((key, i) => {
        params[`v${i}`] = JSONB.has(key) ? JSON.stringify(patch[key] ?? []) : patch[key];
        return `${key} = @v${i}${JSONB.has(key) ? '::jsonb' : ''}`;
    });
    return queryOne(`UPDATE darkweb_investigations SET ${sets.join(', ')} WHERE id = @id AND deleted_at IS NULL RETURNING *`, params);
}

export async function softDelete(id) {
    const res = await query('UPDATE darkweb_investigations SET deleted_at = now() WHERE id = @id AND deleted_at IS NULL', { id });
    return res.rowCount > 0;
}

/** Append one follow-up question and its answer. */
export async function followup(id, question, answer) {
    return queryOne(
        `UPDATE darkweb_investigations
            SET followups = followups || jsonb_build_array(jsonb_build_object('question', @question::text, 'answer', @answer::text, 'askedAt', now()))
          WHERE id = @id AND deleted_at IS NULL
          RETURNING *`,
        { id, question, answer }
    );
}
