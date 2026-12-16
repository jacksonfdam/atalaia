import { query, queryAll, queryOne } from '../db/pool.js';
import DorkTemplate from '../../domain/entities/DorkTemplate.js';
import { normalizeDorkCategory, DorkCategory } from '../../domain/enums/DorkCategory.js';

/**
 * Persistence for the dork catalog.
 *
 * Upserts key on (source, external_id) so re-importing the bundled snapshot is
 * idempotent, and the conflict path deliberately leaves `enabled` alone: an
 * operator who switched a template off keeps it off across a re-import, the same
 * discipline soft deletes give the other stores.
 *
 * `templatesForScan` / `stampScanned` are the active-scan budget cursor: a run
 * takes the least-recently-scanned enabled templates and stamps them, so a run
 * that hits its query budget resumes on the un-run ones next time.
 */

function toEntity(row) {
    if (!row) return null;
    return new DorkTemplate({
        id: row.id,
        source: row.source,
        externalId: row.external_id,
        category: row.category,
        title: row.title,
        dork: row.dork,
        description: row.description,
        severityHint: row.severity_hint,
        tags: row.tags,
        enabled: row.enabled,
        target: row.target,
        lastScannedAt: row.last_scanned_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    });
}

/**
 * Insert a template, or update it in place on (source, external_id). `enabled`
 * is set only on insert — a conflict never flips an operator's switch.
 * @param {object} input
 * @returns {Promise<DorkTemplate>}
 */
export async function upsertTemplate(input) {
    const category = normalizeDorkCategory(input.category) ?? DorkCategory.OTHER;
    const tags = JSON.stringify(Array.isArray(input.tags) ? input.tags : []);
    const row = await queryOne(
        `INSERT INTO dork_templates
            (source, external_id, category, title, dork, description, severity_hint, tags, enabled, target)
         VALUES
            (@source, @externalId, @category, @title, @dork, @description, @severityHint, @tags::jsonb,
             COALESCE(@enabled, true), @target)
         ON CONFLICT (source, external_id) DO UPDATE SET
            category = EXCLUDED.category,
            title = EXCLUDED.title,
            dork = EXCLUDED.dork,
            description = EXCLUDED.description,
            severity_hint = EXCLUDED.severity_hint,
            tags = EXCLUDED.tags,
            target = EXCLUDED.target,
            updated_at = now()
         RETURNING *`,
        {
            source: input.source,
            externalId: input.externalId,
            category,
            title: input.title ?? null,
            dork: input.dork,
            description: input.description ?? null,
            severityHint: input.severityHint ?? null,
            tags,
            enabled: input.enabled === undefined ? null : Boolean(input.enabled),
            target: input.target === 'term' ? 'term' : 'domain',
        }
    );
    return toEntity(row);
}

/**
 * @param {{ category?: string, search?: string, enabledOnly?: boolean }} [options]
 * @returns {Promise<DorkTemplate[]>}
 */
export async function listTemplates({ category = null, search = null, enabledOnly = false } = {}) {
    const clauses = [];
    const params = {};
    if (category) { clauses.push('category = @category'); params.category = normalizeDorkCategory(category) ?? category; }
    if (search) { clauses.push('(title ILIKE @search OR dork ILIKE @search OR description ILIKE @search)'); params.search = `%${search}%`; }
    if (enabledOnly) clauses.push('enabled = true');

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(`SELECT * FROM dork_templates ${where} ORDER BY category, id`, params);
    return rows.map(toEntity);
}

/** @param {number|string} id @returns {Promise<DorkTemplate|null>} */
export async function getTemplate(id) {
    return toEntity(await queryOne('SELECT * FROM dork_templates WHERE id = @id', { id }));
}

/** @param {number|string} id @param {boolean} enabled @returns {Promise<DorkTemplate|null>} */
export async function setTemplateEnabled(id, enabled) {
    const row = await queryOne(
        'UPDATE dork_templates SET enabled = @enabled, updated_at = now() WHERE id = @id RETURNING *',
        { id, enabled: Boolean(enabled) }
    );
    return toEntity(row);
}

/**
 * The next enabled templates to scan: least-recently-scanned first, never-scanned
 * (null) ahead of all. `id` breaks ties for a stable order.
 * @param {number} limit
 * @returns {Promise<DorkTemplate[]>}
 */
export async function templatesForScan(limit) {
    const rows = await queryAll(
        `SELECT * FROM dork_templates
          WHERE enabled = true
          ORDER BY last_scanned_at ASC NULLS FIRST, id
          LIMIT @limit`,
        { limit }
    );
    return rows.map(toEntity);
}

/** Stamp a set of templates as scanned now. @param {Array<number|string>} ids */
export async function stampScanned(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return;
    await query('UPDATE dork_templates SET last_scanned_at = now() WHERE id = ANY(@ids)', { ids });
}
