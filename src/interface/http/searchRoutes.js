import express from 'express';
import { globalSearch, SEARCH_MAX, SEARCH_MIN, SECTION_LIMIT_MAX } from '../../application/globalSearch.js';
import { listAssets } from '../../infrastructure/breach/monitoredAssetStore.js';
import { getSetting } from '../../infrastructure/settings.js';

/**
 * The console's top bar: one search across the monitors, and the list of
 * monitored assets its scope selector offers.
 *
 * GET /search?q=&assetId=&limit=  — per-section results, plus which sections
 *                                   were searched (a monitor that is off is not)
 * GET /search/assets              — the live assets a page can be scoped to
 */
export function createSearchRoutes() {
    const router = express.Router();

    router.get('/', async (req, res) => {
        const term = typeof req.query.q === 'string' ? req.query.q.trim() : '';
        if (term.length < SEARCH_MIN || term.length > SEARCH_MAX) {
            return res.status(400).json({ error: `q must be ${SEARCH_MIN} to ${SEARCH_MAX} characters` });
        }
        const assetId = req.query.assetId === undefined || req.query.assetId === '' ? null : Number(req.query.assetId);
        if (assetId !== null && !Number.isInteger(assetId)) return res.status(400).json({ error: 'assetId must be an integer' });
        const limit = req.query.limit === undefined ? 10 : Number(req.query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > SECTION_LIMIT_MAX) {
            return res.status(400).json({ error: `limit must be between 1 and ${SECTION_LIMIT_MAX}` });
        }
        res.json(await globalSearch(term, { assetId, limit }));
    });

    router.get('/assets', async (_req, res) => {
        const [breach, recon] = await Promise.all([
            getSetting('breachMonitor.enabled'),
            getSetting('reconMonitor.enabled'),
        ]);
        // Assets belong to the monitors: with both off there is nothing to scope.
        if (!breach && !recon) return res.json({ assets: [] });
        const assets = await listAssets();
        res.json({
            assets: assets.map(asset => ({
                id: asset.id,
                kind: asset.kind,
                value: asset.value,
                label: asset.label ?? null,
                ownership: asset.ownership,
                enabled: asset.enabled,
                reconEnabled: asset.reconEnabled,
            })),
        });
    });

    return router;
}
