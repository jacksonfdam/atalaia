import { query, queryAll } from '../db/pool.js';

/**
 * The active-scan rotation cursor, one row per work unit (template, asset,
 * domain asset — 0 when the unit has no domain). A run reads it, takes the
 * least-recently-scanned units within its budget, and stamps them. Units of a
 * deleted asset or domain are dropped at each stamp.
 */

/**
 * Every stamped unit. domainAssetId is null for a unit with no domain.
 * @returns {Promise<Array<{ templateId: number, assetId: number, domainAssetId: number|null, lastScannedAt: string }>>}
 */
export async function loadCursor() {
    const rows = await queryAll('SELECT template_id, asset_id, domain_asset_id, last_scanned_at FROM dork_scan_cursor');
    return rows.map(r => ({
        templateId: Number(r.template_id),
        assetId: Number(r.asset_id),
        domainAssetId: Number(r.domain_asset_id) || null,
        lastScannedAt: new Date(r.last_scanned_at).toISOString(),
    }));
}

/**
 * Stamp units as scanned now, and keep each template's last_scanned_at as the
 * latest of its units (shown in the catalog).
 * @param {Array<{ templateId: number|string, assetId: number|string, domainAssetId?: number|string|null }>} units
 */
export async function stampUnits(units) {
    if (!Array.isArray(units) || units.length === 0) return;
    await query(
        `INSERT INTO dork_scan_cursor (template_id, asset_id, domain_asset_id, last_scanned_at)
         SELECT t, a, d, now()
           FROM unnest(@templates::bigint[], @assets::bigint[], @domains::bigint[]) AS u(t, a, d)
         ON CONFLICT (template_id, asset_id, domain_asset_id) DO UPDATE SET last_scanned_at = now()`,
        {
            templates: units.map(u => u.templateId),
            assets: units.map(u => u.assetId),
            domains: units.map(u => u.domainAssetId ?? 0),
        }
    );
    // Units of a deleted asset or domain can never be planned again; drop them
    // here so the table stays the size of the live catalog.
    await query(
        `DELETE FROM dork_scan_cursor c
          WHERE EXISTS (SELECT 1 FROM monitored_assets a WHERE a.id = c.asset_id AND a.deleted_at IS NOT NULL)
             OR (c.domain_asset_id <> 0 AND NOT EXISTS (
                    SELECT 1 FROM monitored_assets d WHERE d.id = c.domain_asset_id AND d.deleted_at IS NULL))`
    );
    const templateIds = [...new Set(units.map(u => u.templateId))];
    await query('UPDATE dork_templates SET last_scanned_at = now() WHERE id = ANY(@ids)', { ids: templateIds });
}
