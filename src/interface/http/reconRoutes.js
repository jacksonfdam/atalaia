import express from 'express';
import { enqueueAssessment } from '../../application/assessAndNotify.js';
import { assessmentAvailable } from '../../application/assessFinding.js';
import { getSetting } from '../../infrastructure/settings.js';
import {
    listTemplates,
    getTemplate,
    setTemplateEnabled,
    setTemplatesEnabled,
} from '../../infrastructure/recon/dorkTemplateStore.js';
import { importDorkCatalog } from '../../application/importDorkCatalog.js';
import { generateReconChecklists } from '../../application/generateReconChecklist.js';
import { parseDomainList, MAX_DOMAINS } from '../../application/parseDomainList.js';
import { loadStackProfile } from '../../application/loadStackProfile.js';
import { templateRelevance } from '../../application/reconStackRelevance.js';
import { DorkCategory } from '../../domain/enums/DorkCategory.js';
import {
    listProviders,
    getProvider,
    describeProviderStatus,
    setProviderEnabled,
    resetProvider,
} from '../../infrastructure/recon/searchProviderRegistry.js';
import { saveProviderConfig, isEnvLocked } from '../../infrastructure/recon/searchProviderConfig.js';
import { listFindings, getFinding, revealEvidence } from '../../infrastructure/recon/dorkFindingStore.js';
import { acknowledgeReconFinding } from '../../application/acknowledgeReconFinding.js';
import { resolveReconFinding } from '../../application/resolveReconFinding.js';
import { enqueue, queueState } from '../../infrastructure/queue/boss.js';
import { QUEUES } from '../../infrastructure/queue/jobs.js';
import logger from '../../infrastructure/logger.js';
import { createReconSurfaceRoutes } from './reconSurfaceRoutes.js';
import { createReconChecksRoutes } from './reconChecksRoutes.js';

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

// What a hit with no assessment shows when no model can write one, so the
// console says why instead of "pending" forever. Computed per request, never stored.
const NO_MODEL = { error: 'no model configured, or AI assessment is off' };
const presentAssessment = (assessment, available) => assessment ?? (available === false ? NO_MODEL : null);

function presentFinding(f, available) {
    return {
        id: f.id,
        assetId: f.assetId,
        assetValue: f.assetValue,
        templateId: f.templateId,
        category: f.category,
        provider: f.provider,
        url: f.url,
        title: f.title,
        evidenceHint: f.evidenceHint,
        verdict: f.verdict,
        reason: f.reason,
        severity: f.severity,
        status: f.status,
        remediation: f.remediation,
        assessment: presentAssessment(f.assessment, available),
        firstObservedAt: f.firstObservedAt,
        observedAt: f.observedAt,
        // When the alert went out; null below the alert threshold or until sent.
        notifiedAt: f.notifiedAt ?? null,
        notifiedChannels: f.notifiedChannels ?? null,
    };
}

function presentTemplate(t, profile = null) {
    const relevance = profile ? templateRelevance(t, profile) : { relevant: true, reason: null };
    return {
        id: t.id,
        source: t.source,
        externalId: t.externalId,
        category: t.category,
        title: t.title,
        dork: t.dork,
        description: t.description,
        remediation: t.remediation,
        severityHint: t.severityHint,
        tags: t.tags,
        enabled: t.enabled,
        target: t.target,
        lastScannedAt: t.lastScannedAt,
        relevant: relevance.relevant,
        relevanceReason: relevance.reason,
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
        const profile = await loadStackProfile();
        res.json({
            stack: { filtered: profile.filtered, source: profile.source, repositories: profile.repositories },
            templates: templates.map(t => presentTemplate(t, profile)),
        });
    });

    router.get('/catalog/categories', (_req, res) => {
        res.json({ categories: Object.values(DorkCategory) });
    });

    router.post('/catalog/refresh', async (_req, res) => {
        const result = await importDorkCatalog();
        res.json(result);
    });

    // Bulk switch: the "select all / none" of the catalog. Named ids only, so the
    // client decides exactly which rows (e.g. the filtered view) it means.
    router.patch('/catalog', async (req, res) => {
        const { ids, enabled } = req.body ?? {};
        if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be a boolean' });
        if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => Number.isInteger(id))) {
            return res.status(400).json({ error: 'ids must be a non-empty array of template ids' });
        }
        const updated = await setTemplatesEnabled(ids, enabled);
        res.json({ updated: updated.length, enabled });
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

    // One or many domains. GET takes `domain` / `domains` (single or pasted list);
    // POST takes `{ domains }` as a string or an array, for a long list. `all`
    // ignores the stack filter and returns the whole catalog.
    async function checklist(input, res) {
        const { domains, invalid } = parseDomainList(input.domains);
        if (domains.length === 0) {
            return res.status(400).json({ error: 'at least one valid domain is required', invalid });
        }
        if (domains.length > MAX_DOMAINS) {
            return res.status(400).json({ error: `at most ${MAX_DOMAINS} domains per checklist`, received: domains.length });
        }
        const [templates, profile] = await Promise.all([listTemplates({ enabledOnly: true }), loadStackProfile()]);
        res.json({ ...generateReconChecklists(domains, templates, { profile, includeAll: input.all }), invalid });
    }

    router.get('/checklist', (req, res) =>
        checklist({ domains: req.query.domains ?? req.query.domain, all: req.query.all === 'true' }, res));

    router.post('/checklist', (req, res) =>
        checklist({ domains: req.body?.domains ?? req.body?.domain, all: req.body?.all === true }, res));

    // --- Search providers ---------------------------------------------------

    router.get('/providers', async (_req, res) => {
        const providers = await listProviders();
        const described = await Promise.all(providers.map(describeProviderStatus));
        res.json({ providers: described });
    });

    router.patch('/providers/:name', async (req, res) => {
        const { enabled } = req.body ?? {};
        if (typeof enabled !== 'boolean') {
            return res.status(400).json({ error: 'enabled must be a boolean' });
        }
        try {
            const provider = await setProviderEnabled(req.params.name, enabled, req.get('X-Actor') || 'api');
            res.json(await describeProviderStatus(provider));
        } catch (error) {
            res.status(404).json({ error: error.message });
        }
    });

    router.delete('/providers/:name/override', async (req, res) => {
        try {
            const provider = await resetProvider(req.params.name);
            res.json(await describeProviderStatus(provider));
        } catch (error) {
            res.status(404).json({ error: error.message });
        }
    });

    // Store (or clear) a provider API key. Refused with 409 when the
    // environment pins the key, mirroring the breach source guard.
    router.put('/providers/:name', async (req, res) => {
        const name = req.params.name.toLowerCase();
        const provider = await getProvider(name);
        if (!provider) return res.status(404).json({ error: `Unknown search provider: ${name}` });

        if (isEnvLocked(name)) {
            return res.status(409).json({
                error: 'This key is pinned by an environment variable',
                locked: true,
                hint: `Unset ${name.toUpperCase()}_API_KEY to manage it here.`,
            });
        }

        const { apiKey, baseUrl } = req.body ?? {};
        try {
            const status = await saveProviderConfig(name, { apiKey, baseUrl }, req.get('X-Actor') || 'api');
            res.json(status);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // --- Findings -----------------------------------------------------------

    router.get('/findings', async (req, res) => {
        const findings = await listFindings({
            assetId: req.query.assetId ? Number(req.query.assetId) : null,
            category: req.query.category ?? null,
            severity: req.query.severity ?? null,
            status: req.query.status ?? null,
        });
        const available = await assessmentAvailable();
        res.json({ findings: findings.map(f => presentFinding(f, available)) });
    });

    router.get('/findings/:id', async (req, res) => {
        const finding = await getFinding(req.params.id);
        if (!finding) return res.status(404).json({ error: 'Finding not found' });
        res.json(presentFinding(finding, await assessmentAvailable()));
    });

    // The one route that returns a decrypted snippet, for a deliberate reveal.
    router.get('/findings/:id/evidence', async (req, res) => {
        const evidence = await revealEvidence(req.params.id);
        if (evidence === null) return res.status(404).json({ error: 'No evidence stored' });
        res.json({ evidence });
    });

    router.post('/findings/:id/acknowledge', async (req, res) => {
        try {
            const finding = await acknowledgeReconFinding(req.params.id, req.get('X-Actor') || 'api:admin');
            res.json(presentFinding(finding));
        } catch (error) {
            res.status(/not found/.test(error.message) ? 404 : 409).json({ error: error.message });
        }
    });

    router.post('/findings/:id/resolve', async (req, res) => {
        try {
            const finding = await resolveReconFinding(req.params.id, req.get('X-Actor') || 'api:admin');
            res.json(presentFinding(finding));
        } catch (error) {
            res.status(/not found/.test(error.message) ? 404 : 409).json({ error: error.message });
        }
    });

    // Regenerate the model's assessment (e.g. after switching models). Never
    // re-sends the alert.
    router.post('/findings/:id/assessment', async (req, res) => {
        const row = await getFinding(req.params.id);
        if (!row) return res.status(404).json({ error: 'Finding not found' });
        if (!(await assessmentAvailable())) {
            return res.status(409).json({
                error: 'assessment_unavailable',
                hint: 'Configure a model and switch AI assessment on.',
            });
        }
        await enqueueAssessment({ kind: 'recon', id: req.params.id, notify: false, force: true });
        res.status(202).json({ queued: true });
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

    // Runs and the attack surface, behind the same flag.
    router.use(createReconSurfaceRoutes());
    router.use(createReconChecksRoutes());

    return router;
}
