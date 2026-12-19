import { query, queryAll, queryOne } from '../db/pool.js';
import { likePattern } from '../db/likePattern.js';
import MonitoredAsset from '../../domain/entities/MonitoredAsset.js';
import { AssetKind, AssetOwnership, isValidOwnership, normalizeAssetKind, RECON_TERM_KINDS } from '../../domain/enums/AssetKind.js';

/**
 * Persistence for the assets the Breach Monitor watches.
 *
 * Soft deletes throughout: a removed asset keeps its row with deleted_at set, so
 * the live/deleted distinction and the "re-add is allowed" partial unique index
 * both hold. Values are stored trimmed and lower-cased — matching is
 * case-insensitive, and normalising once here keeps the matcher simple.
 */

function toEntity(row) {
    if (!row) return null;
    return new MonitoredAsset({
        id: row.id,
        kind: row.kind,
        value: row.value,
        pattern: row.pattern,
        label: row.label,
        enabled: row.enabled,
        reconEnabled: row.recon_enabled,
        ownership: row.ownership,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        deletedAt: row.deleted_at,
    });
}

/**
 * The ownership to store: 'owned' unless the caller asks for 'third_party' on a
 * DOMAIN. Throws on an unknown value, and on third_party for any other kind —
 * only a domain can belong to someone else in a way that changes behaviour.
 */
function resolveOwnership(kind, ownership) {
    if (ownership === undefined || ownership === null) return AssetOwnership.OWNED;
    if (!isValidOwnership(ownership)) throw new Error(`Unknown ownership: ${ownership}`);
    if (ownership === AssetOwnership.THIRD_PARTY && kind !== AssetKind.DOMAIN) {
        throw new Error('ownership_not_applicable');
    }
    return ownership;
}

/** Store form of an asset value: trimmed, lower-cased. */
function normalizeValue(value) {
    return String(value ?? '').trim().toLowerCase();
}

/**
 * @param {{ includeDeleted?: boolean, enabledOnly?: boolean }} [options]
 * @returns {Promise<MonitoredAsset[]>}
 */
export async function listAssets({ includeDeleted = false, enabledOnly = false } = {}) {
    const clauses = [];
    if (!includeDeleted) clauses.push('deleted_at IS NULL');
    if (enabledOnly) clauses.push('enabled = true');

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(
        `SELECT * FROM monitored_assets ${where} ORDER BY created_at DESC`
    );
    return rows.map(toEntity);
}

/**
 * Live assets whose value or label contains the term.
 * @param {string} term
 * @param {{ limit?: number }} [options]
 * @returns {Promise<MonitoredAsset[]>}
 */
export async function searchAssets(term, { limit = 10 } = {}) {
    const rows = await queryAll(
        `SELECT * FROM monitored_assets
          WHERE deleted_at IS NULL
            AND (value ILIKE @pattern ESCAPE '\\' OR label ILIKE @pattern ESCAPE '\\')
          ORDER BY value
          LIMIT @limit`,
        { pattern: likePattern(term), limit }
    );
    return rows.map(toEntity);
}

/** Enabled, non-deleted assets — the set the matcher runs against. */
export async function enabledAssets() {
    return listAssets({ enabledOnly: true });
}

/** Whether an asset kind can be searched as a recon term. @param {string} kind */
export function isReconTermKind(kind) {
    return RECON_TERM_KINDS.includes(kind);
}

/**
 * The term assets the active recon scan searches: live, enabled, of a term kind,
 * and opted in by the operator. Nothing else is ever sent to a search provider.
 * @returns {Promise<MonitoredAsset[]>}
 */
export async function reconTermAssets() {
    const rows = await queryAll(
        `SELECT * FROM monitored_assets
          WHERE deleted_at IS NULL AND enabled = true AND recon_enabled = true
            AND kind = ANY(@kinds)
          ORDER BY id`,
        { kinds: [...RECON_TERM_KINDS] }
    );
    return rows.map(toEntity);
}

/** @param {number|string} id @returns {Promise<MonitoredAsset|null>} */
export async function getAsset(id) {
    const row = await queryOne('SELECT * FROM monitored_assets WHERE id = @id', { id });
    return toEntity(row);
}

/**
 * Add an asset, or revive a previously-deleted one with the same (kind, value)
 * rather than colliding with its leftover row.
 *
 * @param {{ kind: string, value: string, pattern?: string, label?: string, reconEnabled?: boolean, ownership?: string }} input
 * @returns {Promise<MonitoredAsset>}
 * @throws {Error} on an unknown kind, or when the live asset already exists
 */
export async function createAsset(input) {
    const kind = normalizeAssetKind(input.kind);
    if (!kind) throw new Error(`Unknown asset kind: ${input.kind}`);

    const value = normalizeValue(input.value);
    if (!value) throw new Error('Asset value is required');

    const existingLive = await queryOne(
        'SELECT id FROM monitored_assets WHERE kind = @kind AND value = @value AND deleted_at IS NULL',
        { kind, value }
    );
    if (existingLive) throw new Error('Asset already monitored');

    const reconEnabled = input.reconEnabled === true;
    if (reconEnabled && !isReconTermKind(kind)) throw new Error('recon_not_applicable');
    const ownership = resolveOwnership(kind, input.ownership);

    // A prior deleted row with the same key blocks the insert's partial unique
    // index path only if it were live; it is not, but the key may still exist —
    // revive it so we never accumulate duplicates.
    const deleted = await queryOne(
        'SELECT id FROM monitored_assets WHERE kind = @kind AND value = @value AND deleted_at IS NOT NULL',
        { kind, value }
    );

    if (deleted) {
        const row = await queryOne(
            `UPDATE monitored_assets
                SET pattern = @pattern, label = @label, enabled = true,
                    recon_enabled = @reconEnabled, ownership = @ownership,
                    deleted_at = NULL, updated_at = now()
              WHERE id = @id
              RETURNING *`,
            { id: deleted.id, pattern: input.pattern ?? null, label: input.label ?? null, reconEnabled, ownership }
        );
        return toEntity(row);
    }

    const row = await queryOne(
        `INSERT INTO monitored_assets (kind, value, pattern, label, recon_enabled, ownership)
         VALUES (@kind, @value, @pattern, @label, @reconEnabled, @ownership)
         RETURNING *`,
        { kind, value, pattern: input.pattern ?? null, label: input.label ?? null, reconEnabled, ownership }
    );
    return toEntity(row);
}

/**
 * Patch an asset's mutable fields. Only provided keys change.
 * @param {number|string} id
 * @param {{ label?: string, pattern?: string, enabled?: boolean, reconEnabled?: boolean, ownership?: string }} patch
 * @returns {Promise<MonitoredAsset|null>}
 */
export async function updateAsset(id, patch) {
    const sets = [];
    const params = { id };

    if (patch.label !== undefined) { sets.push('label = @label'); params.label = patch.label; }
    if (patch.pattern !== undefined) { sets.push('pattern = @pattern'); params.pattern = patch.pattern; }
    if (patch.enabled !== undefined) { sets.push('enabled = @enabled'); params.enabled = Boolean(patch.enabled); }
    if (patch.reconEnabled !== undefined) {
        if (patch.reconEnabled === true) {
            const current = await getAsset(id);
            if (current && !isReconTermKind(current.kind)) throw new Error('recon_not_applicable');
        }
        sets.push('recon_enabled = @reconEnabled');
        params.reconEnabled = patch.reconEnabled === true;
    }

    if (patch.ownership !== undefined) {
        const current = await getAsset(id);
        if (!current) return null;
        sets.push('ownership = @ownership');
        params.ownership = resolveOwnership(current.kind, patch.ownership);
    }

    if (sets.length === 0) return getAsset(id);

    sets.push('updated_at = now()');
    const row = await queryOne(
        `UPDATE monitored_assets SET ${sets.join(', ')}
          WHERE id = @id AND deleted_at IS NULL
          RETURNING *`,
        params
    );
    return toEntity(row);
}

/**
 * Soft-delete an asset. Returns false when it was already gone.
 * @param {number|string} id
 * @returns {Promise<boolean>}
 */
export async function deleteAsset(id) {
    const { rowCount } = await query(
        'UPDATE monitored_assets SET deleted_at = now(), updated_at = now() WHERE id = @id AND deleted_at IS NULL',
        { id }
    );
    return rowCount > 0;
}

/**
 * The row for (kind, value) whether live or soft-deleted, or null. Lets an
 * automatic creator tell "never seen" from "the operator removed it", so a
 * removed asset is never quietly brought back.
 * @param {string} kind @param {string} value
 * @returns {Promise<MonitoredAsset|null>}
 */
export async function findAssetAnyState(kind, value) {
    const row = await queryOne(
        'SELECT * FROM monitored_assets WHERE kind = @kind AND value = @value ORDER BY deleted_at NULLS FIRST LIMIT 1',
        { kind, value: normalizeValue(value) }
    );
    return toEntity(row);
}
