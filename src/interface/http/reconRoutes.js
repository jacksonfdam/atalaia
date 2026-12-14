import express from 'express';
import { getSetting } from '../../infrastructure/settings.js';
import {
    listTemplates,
    getTemplate,
    setTemplateEnabled,
} from '../../infrastructure/recon/dorkTemplateStore.js';
import { importDorkCatalog } from '../../application/importDorkCatalog.js';
import { generateReconChecklist } from '../../application/generateReconChecklist.js';
import { DorkCategory } from '../../domain/enums/DorkCategory.js';
import { enqueue, queueState } from '../../infrastructure/queue/boss.js';
import { QUEUES } from '../../infrastructure/queue/jobs.js';
import logger from '../../infrastructure/logger.js';

/**
 * Recon Monitor REST surface.
 *
 * Passive endpoints (catalog + checklist) need no provider and no key; active
 * endpoints (providers, findings, scan) are added in later tasks. The whole
 * section is gated by the feature flag, so it can be switched off in one place;
 * when off it answers 403, like the Breach Monitor.
 */

/** Feature flag gate. */
async function requireReconEnabled(_req, res, next) {
    try {
        if (await getSetting('reconMonitor.enabled')) return next();
    } catch (err) {
        logger.warn({ err }, 'Failed to read the recon monitor flag');
    }
    return res.status(403).json({
        error: 'feature_disabled',
        hint: 'Enable the recon monitor in settings, or set RECON_MONITOR_ENABLED.',
    });
}

function presentTemplate(t) {
    return {
        id: t.id,
        source: t.source,
        externalId: t.externalId,
        category: t.category,
        title: t.title,
        dork: t.dork,
        description: t.description,
        severityHint: t.severityHint,
        tags: t.tags,
        enabled: t.enabled,
        lastScannedAt: t.lastScannedAt,
    };
}

export function createReconRoutes() {
    const router = express.Router();
    router.use(requireReconEnabled);

    // --- Catalog ------------------------------------------------------------

    router.get('/catalog', async (req, res) => {
        const { category, search } = req.query;
        const templates = await listTemplates({
            category: category ? String(category) : null,
            search: search ? String(search) : null,
        });
        res.json({ templates: templates.map(presentTemplate) });
    });

    router.get('/catalog/categories', (_req, res) => {
        res.json({ categories: Object.values(DorkCategory) });
    });

    router.post('/catalog/refresh', async (_req, res) => {
        const result = await importDorkCatalog();
        res.json(result);
    });

    router.patch('/catalog/:id', async (req, res) => {
        if (typeof req.body?.enabled !== 'boolean') {
            return res.status(400).json({ error: 'enabled must be a boolean' });
        }
        const updated = await setTemplateEnabled(req.params.id, req.body.enabled);
        if (!updated) return res.status(404).json({ error: 'template not found' });
        res.json(presentTemplate(updated));
    });

    // --- Checklist (passive, outbound-free) ---------------------------------

    router.get('/checklist', async (req, res) => {
        const domain = req.query.domain ? String(req.query.domain).trim() : '';
        if (!domain) return res.status(400).json({ error: 'domain is required' });
        const templates = await listTemplates({ enabledOnly: true });
        const groups = generateReconChecklist(domain, templates);
        res.json({ domain, groups });
    });

    // --- Active scan (detached, like breach collection) ---------------------

    router.get('/scan', async (_req, res) => {
        res.json(await queueState(QUEUES.RECON_SCAN));
    });

    router.post('/scan', async (_req, res) => {
        const { accepted, jobId } = await enqueue(QUEUES.RECON_SCAN);
        if (!accepted) {
            return res.status(409).json({
                error: 'A recon scan is already running',
                ...(await queueState(QUEUES.RECON_SCAN)),
            });
        }
        res.status(202).json({ accepted: true, jobId });
    });

    return router;
}
