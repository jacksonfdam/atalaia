import express from 'express';
import { getSetting } from '../../infrastructure/settings.js';
import {
    listAssets,
    createAsset,
    updateAsset,
    deleteAsset,
} from '../../infrastructure/breach/monitoredAssetStore.js';
import {
    listSources,
    getSource,
    describeSourceStatus,
    setSourceEnabled,
    resetSource,
} from '../../infrastructure/breach/breachSourceRegistry.js';
import { saveSourceConfig, isEnvLocked } from '../../infrastructure/breach/breachSourceConfig.js';
import { importBreachContent } from '../../application/importBreachContent.js';
import logger from '../../infrastructure/logger.js';

/**
 * Breach Monitor REST surface. Every route is gated by the feature flag, so the
 * whole capability can be switched off in one place; when off it answers 403
 * rather than half-working.
 *
 * Nothing here returns a stored secret: assets carry no secret, findings expose
 * only a masked hint, and source config exposes only "configured + hint".
 */

/** Feature flag gate. */
async function requireBreachEnabled(_req, res, next) {
    try {
        if (await getSetting('breachMonitor.enabled')) return next();
    } catch (err) {
        logger.warn({ err }, 'Failed to read the breach monitor flag');
    }
    return res.status(403).json({
        error: 'feature_disabled',
        hint: 'Enable breach monitoring in settings, or set BREACH_MONITOR_ENABLED.',
    });
}

function presentAsset(asset) {
    return {
        id: asset.id,
        kind: asset.kind,
        value: asset.value,
        pattern: asset.pattern,
        label: asset.label,
        enabled: asset.enabled,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
    };
}

function presentFinding(finding) {
    return {
        id: finding.id,
        assetId: finding.assetId,
        assetKind: finding.assetKind,
        assetValue: finding.assetValue,
        sourceName: finding.sourceName,
        sourceRef: finding.sourceRef,
        matchKind: finding.matchKind,
        verdict: finding.verdict,
        reason: finding.reason,
        evidenceHint: finding.evidenceHint,
        severity: finding.severity,
        observedAt: finding.observedAt,
    };
}

export function createBreachRoutes() {
    const router = express.Router();
    router.use(requireBreachEnabled);

    // --- Monitored assets ---------------------------------------------------

    router.get('/assets', async (_req, res) => {
        res.json({ assets: (await listAssets()).map(presentAsset) });
    });

    router.post('/assets', async (req, res) => {
        const { kind, value, pattern, label } = req.body ?? {};
        if (!kind || !value) {
            return res.status(400).json({ error: 'kind and value are required' });
        }
        try {
            const asset = await createAsset({ kind, value, pattern, label });
            res.status(201).json(presentAsset(asset));
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    router.patch('/assets/:id', async (req, res) => {
        const { label, pattern, enabled } = req.body ?? {};
        const asset = await updateAsset(req.params.id, { label, pattern, enabled });
        if (!asset) return res.status(404).json({ error: 'Asset not found' });
        res.json(presentAsset(asset));
    });

    router.delete('/assets/:id', async (req, res) => {
        const removed = await deleteAsset(req.params.id);
        if (!removed) return res.status(404).json({ error: 'Asset not found' });
        res.status(204).end();
    });

    // --- Sources ------------------------------------------------------------

    router.get('/sources', async (_req, res) => {
        const sources = await listSources();
        const described = await Promise.all(sources.map(describeSourceStatus));
        res.json({ sources: described });
    });

    router.patch('/sources/:name', async (req, res) => {
        const { enabled } = req.body ?? {};
        if (typeof enabled !== 'boolean') {
            return res.status(400).json({ error: 'enabled must be a boolean' });
        }
        try {
            const source = await setSourceEnabled(req.params.name, enabled, req.get('X-Actor') || 'api');
            res.json(await describeSourceStatus(source));
        } catch (error) {
            res.status(404).json({ error: error.message });
        }
    });

    router.delete('/sources/:name/override', async (req, res) => {
        try {
            const source = await resetSource(req.params.name);
            res.json(await describeSourceStatus(source));
        } catch (error) {
            res.status(404).json({ error: error.message });
        }
    });

    // Store (or clear) a vendor API key. Refused with 409 when the environment
    // pins the key, mirroring the settings/LLM guards.
    router.put('/sources/:name/config', async (req, res) => {
        const name = req.params.name.toLowerCase();
        const source = await getSource(name);
        if (!source) return res.status(404).json({ error: `Unknown breach source: ${name}` });

        if (isEnvLocked(name)) {
            return res.status(409).json({
                error: 'This key is pinned by an environment variable',
                locked: true,
                hint: `Unset ${name.toUpperCase()}_API_KEY to manage it here.`,
            });
        }

        const { apiKey, baseUrl } = req.body ?? {};
        try {
            const status = await saveSourceConfig(name, { apiKey, baseUrl }, req.get('X-Actor') || 'api');
            res.json(status);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // --- Manual import ------------------------------------------------------

    router.post('/import', async (req, res) => {
        const { sourceUrl, content, html } = req.body ?? {};
        if (!content && !html) {
            return res.status(400).json({ error: 'content or html is required' });
        }
        const result = await importBreachContent({ sourceUrl, content, html }, req.get('X-Actor') || 'api');
        res.status(201).json({
            items: result.items,
            findings: result.findings.map(presentFinding),
        });
    });

    return router;
}
