import express from 'express';
import { enqueueAssessment } from '../../application/assessAndNotify.js';
import { assessmentAvailable } from '../../application/assessFinding.js';
import { getSetting } from '../../infrastructure/settings.js';
import {
    listAssets,
    createAsset,
    updateAsset,
    deleteAsset,
    isReconTermKind,
} from '../../infrastructure/breach/monitoredAssetStore.js';
import {
    listSources,
    getSource,
    describeSourceStatus,
    setSourceEnabled,
    resetSource,
} from '../../infrastructure/breach/breachSourceRegistry.js';
import {
    saveSourceConfig,
    saveSourceSettings,
    isEnvLocked,
    saveBrowserCredentials,
    saveBrowserRecipe,
    saveStorageState,
    isCredsEnvLocked,
    envCredsFor,
} from '../../infrastructure/breach/breachSourceConfig.js';
import { isCompleteRecipe } from '../../infrastructure/breach/sources/forumRecipes.js';
import { listFindings, findingCountsBySource } from '../../infrastructure/breach/breachFindingStore.js';
import { listIncidents, getIncident, incidentCounts } from '../../infrastructure/breach/incidentStore.js';
import { importBreachContent } from '../../application/importBreachContent.js';
import { parseAssetList } from '../../application/parseAssetList.js';
import { AssetKind, isValidOwnership, normalizeAssetKind } from '../../domain/enums/AssetKind.js';
import { incidentKindOf, isValidIncidentKind } from '../../domain/enums/IncidentKind.js';
import { isValidSeverity } from '../../domain/enums/Severity.js';
import { isValidResolution } from '../../domain/enums/IncidentResolution.js';
import { isValidStatus } from '../../domain/enums/Status.js';
import { acknowledgeIncident } from '../../application/acknowledgeIncident.js';
import { dismissIncident, resolveIncident } from '../../application/resolveIncident.js';
import { enqueue, queueState } from '../../infrastructure/queue/boss.js';
import { QUEUES } from '../../infrastructure/queue/jobs.js';
import logger from '../../infrastructure/logger.js';

/**
 * Breach Monitor REST surface. Every route is gated by the feature flag, so the
 * whole capability can be switched off in one place; when off it answers 403
 * rather than half-working.
 *
 * Nothing here returns a stored secret: assets carry no secret, findings expose
 * only a masked hint, and source config exposes only "configured + hint".
 */

/** Feature flag gate. Also guards the dark-web catalog, part of the same monitor. */
export async function requireBreachEnabled(_req, res, next) {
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
        reconEnabled: asset.reconEnabled,
        ownership: asset.ownership,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
    };
}

// What a hit with no assessment shows when no model can write one, so the
// console says why instead of "pending" forever. Computed per request, never stored.
const NO_MODEL = { error: 'no model configured, or AI assessment is off' };
const presentAssessment = (assessment, available) => assessment ?? (available === false ? NO_MODEL : null);

/**
 * The incident list's query: every filter optional, each checked against its
 * enum so a typo is a 400 rather than an empty list that reads as "nothing".
 * @returns {{ status: string|null, severity: string|null, sourceName: string|null, assetId: number|null, kinds: string[]|null, sort: string, limit: number, resolution: string|null, error?: string }}
 */
export function parseIncidentFilters(query) {
    const text = value => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
    const filters = {
        status: text(query.status),
        severity: text(query.severity)?.toUpperCase() ?? null,
        sourceName: text(query.source),
        assetId: text(query.assetId) === null ? null : Number(query.assetId),
        // One kind, or several comma-separated (the Dark Web page wants darkweb and ransomware).
        kinds: text(query.kind)?.split(',').map(k => k.trim()).filter(Boolean) ?? null,
        sort: text(query.sort) ?? 'recent',
        limit: text(query.limit) === null ? INCIDENT_LIST_DEFAULT : Number(query.limit),
        resolution: text(query.resolution),
    };
    if (filters.status !== null && !isValidStatus(filters.status)) return { error: `Unknown status: ${filters.status}` };
    if (filters.severity !== null && !isValidSeverity(filters.severity)) return { error: `Unknown severity: ${filters.severity}` };
    if (filters.assetId !== null && !Number.isInteger(filters.assetId)) return { error: 'assetId must be an integer' };
    const badKind = filters.kinds?.find(k => !isValidIncidentKind(k));
    if (badKind !== undefined) return { error: `Unknown kind: ${badKind}` };
    if (filters.resolution !== null && !isValidResolution(filters.resolution)) return { error: `Unknown resolution: ${filters.resolution}` };
    if (!INCIDENT_SORTS.includes(filters.sort)) return { error: `sort must be one of ${INCIDENT_SORTS.join(', ')}` };
    if (!Number.isInteger(filters.limit) || filters.limit < 1 || filters.limit > INCIDENT_LIST_MAX) {
        return { error: `limit must be between 1 and ${INCIDENT_LIST_MAX}` };
    }
    return filters;
}

const INCIDENT_SORTS = ['recent', 'severity'];
const INCIDENT_LIST_DEFAULT = 200;
const INCIDENT_LIST_MAX = 500;

function presentIncident(incident, available) {
    return {
        id: incident.id,
        fingerprint: incident.fingerprint,
        kind: incidentKindOf(incident.fingerprint),
        title: incident.title,
        severity: incident.severity,
        status: incident.status,
        assetId: incident.assetId,
        sourceName: incident.sourceName,
        recordCount: incident.recordCount,
        evidence: incident.evidence,
        assessment: presentAssessment(incident.assessment, available),
        firstSeenAt: incident.firstSeenAt,
        lastSeenAt: incident.lastSeenAt,
        statusChangedBy: incident.statusChangedBy,
        statusChangedAt: incident.statusChangedAt,
        resolvedAt: incident.resolvedAt,
        resolution: incident.resolution ?? null,
        // When the one instant alert went out; null until it has.
        notifiedAt: incident.notifiedAt ?? null,
        notifiedChannels: incident.notifiedChannels ?? null,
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

    // --- Dashboard ----------------------------------------------------------

    router.get('/overview', async (_req, res) => {
        const [assets, sources, counts, coverage, recent, scan] = await Promise.all([
            listAssets(),
            listSources(),
            incidentCounts(),
            findingCountsBySource(),
            listIncidents({ limit: 10 }),
            queueState(QUEUES.BREACH_COLLECT),
        ]);

        const described = await Promise.all(sources.map(describeSourceStatus));

        res.json({
            assets: { total: assets.length, enabled: assets.filter(a => a.enabled).length },
            incidents: counts,
            recentIncidents: recent.map(i => presentIncident(i)),
            sources: described.map(source => ({
                ...source,
                findings: coverage.get(source.name)?.findings ?? 0,
                lastObservedAt: coverage.get(source.name)?.lastObservedAt ?? null,
            })),
            scan,
        });
    });

    // --- Monitored assets ---------------------------------------------------

    router.get('/assets', async (_req, res) => {
        res.json({ assets: (await listAssets()).map(presentAsset) });
    });

    router.post('/assets', async (req, res) => {
        const { kind, value, pattern, label, reconEnabled, ownership } = req.body ?? {};
        if (!kind || !value) {
            return res.status(400).json({ error: 'kind and value are required' });
        }
        try {
            const asset = await createAsset({ kind, value, pattern, label, reconEnabled, ownership });
            res.status(201).json(presentAsset(asset));
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Bulk import: a pasted or uploaded list of values (one per line, or
    // comma/semicolon separated — a flat CSV row works too). `kind` applies one
    // kind to every entry; omit it or pass 'AUTO' to detect email/domain/IP per
    // value. Each entry runs through the same create path, so stored duplicates
    // are skipped and soft-deleted assets are revived.
    router.post('/assets/bulk', async (req, res) => {
        const { text, kind, reconEnabled, ownership } = req.body ?? {};
        if (!text || !String(text).trim()) {
            return res.status(400).json({ error: 'text is required' });
        }
        if (kind && kind !== 'AUTO' && !normalizeAssetKind(kind)) {
            return res.status(400).json({ error: `Unknown asset kind: ${kind}` });
        }

        if (ownership !== undefined && !isValidOwnership(ownership)) {
            return res.status(400).json({ error: `Unknown ownership: ${ownership}` });
        }

        const entries = parseAssetList(text, kind);
        if (entries.length === 0) {
            return res.status(400).json({ error: 'No asset values found' });
        }

        const created = [];
        const duplicates = [];
        const failed = [];
        for (const entry of entries) {
            try {
                // The opt-in applies to the term kinds in the list; a domain or an
                // IP in the same paste is still added, just not as a recon term.
                const optIn = reconEnabled === true && isReconTermKind(normalizeAssetKind(entry.kind));
                // Likewise ownership: it marks the domains in the list, nothing else.
                const owner = normalizeAssetKind(entry.kind) === AssetKind.DOMAIN ? ownership : undefined;
                created.push(presentAsset(await createAsset({ ...entry, reconEnabled: optIn, ownership: owner })));
            } catch (error) {
                if (/already monitored/i.test(error.message)) duplicates.push(entry.value);
                else failed.push({ value: entry.value, error: error.message });
            }
        }

        res.status(201).json({ total: entries.length, created, duplicates, failed });
    });

    router.patch('/assets/:id', async (req, res) => {
        const { label, pattern, enabled, reconEnabled, ownership } = req.body ?? {};
        let asset;
        try {
            asset = await updateAsset(req.params.id, { label, pattern, enabled, reconEnabled, ownership });
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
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

    // Non-secret per-source settings: the Reddit source's subreddit list. One
    // entry per bare subreddit (`netsec`, `r/netsec`), a combined listing, a
    // saved search, or a full RSS URL. Stored in config_json; no key.
    router.put('/sources/:name/settings', async (req, res) => {
        const name = req.params.name.toLowerCase();
        const source = await getSource(name);
        if (!source) return res.status(404).json({ error: `Unknown breach source: ${name}` });

        const raw = req.body?.subreddits;
        if (!Array.isArray(raw)) {
            return res.status(400).json({ error: 'subreddits must be an array' });
        }
        const subreddits = raw.map(entry => String(entry ?? '').trim()).filter(Boolean);
        if (subreddits.length === 0) {
            return res.status(400).json({ error: 'Provide at least one subreddit' });
        }

        const status = await saveSourceSettings(name, { subreddits }, req.get('X-Actor') || 'api');
        res.json(status);
    });

    // --- Browser (forum) source: credentials, recipe, session ---------------
    // The operator's own forum credentials, written write-only (masked back),
    // refused with 409 when the environment pins them. The generic entry also
    // takes a login/search recipe; any browser source may carry a session-state
    // escape hatch for a forum behind a bot wall.
    const requireBrowserSource = async (req, res) => {
        const name = req.params.name.toLowerCase();
        const source = await getSource(name);
        if (!source) {
            res.status(404).json({ error: `Unknown breach source: ${name}` });
            return null;
        }
        if (source.kind !== 'browser') {
            res.status(400).json({ error: `${name} is not a browser (forum) source` });
            return null;
        }
        return name;
    };

    router.put('/sources/:name/credentials', async (req, res) => {
        const name = await requireBrowserSource(req, res);
        if (!name) return;

        if (isCredsEnvLocked(name)) {
            const { userVar, passVar } = envCredsFor(name);
            return res.status(409).json({
                error: 'These credentials are pinned by environment variables',
                locked: true,
                hint: `Unset ${userVar}/${passVar} to manage them here.`,
            });
        }

        const { username, password } = req.body ?? {};
        try {
            const status = await saveBrowserCredentials(name, { username, password }, req.get('X-Actor') || 'api');
            res.json(status);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    router.put('/sources/:name/recipe', async (req, res) => {
        const name = await requireBrowserSource(req, res);
        if (!name) return;

        const { recipe } = req.body ?? {};
        if (!isCompleteRecipe(recipe)) {
            return res.status(400).json({ error: 'Incomplete recipe: every field is required and the search template needs {asset}' });
        }
        const status = await saveBrowserRecipe(name, recipe, req.get('X-Actor') || 'api');
        res.json(status);
    });

    router.put('/sources/:name/session', async (req, res) => {
        const name = await requireBrowserSource(req, res);
        if (!name) return;

        const { storageState } = req.body ?? {};
        // A non-empty session must be parseable JSON, or every later collect run
        // would throw on JSON.parse and leave a silently dead session. Validate
        // here so the operator gets immediate feedback, like /recipe does.
        if (storageState) {
            try {
                JSON.parse(storageState);
            } catch {
                return res.status(400).json({
                    error: 'storageState must be valid JSON (an exported Playwright storageState)',
                });
            }
        }
        try {
            const status = await saveStorageState(name, storageState, req.get('X-Actor') || 'api');
            res.json(status);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // --- Findings and incidents --------------------------------------------

    router.get('/findings', async (req, res) => {
        const assetId = req.query.assetId ? Number(req.query.assetId) : null;
        const sourceName = req.query.source ?? null;
        const findings = await listFindings({ assetId, sourceName });
        res.json({ findings: findings.map(presentFinding) });
    });

    router.get('/incidents', async (req, res) => {
        const filters = parseIncidentFilters(req.query);
        if (filters.error) return res.status(400).json({ error: filters.error });
        const incidents = await listIncidents(filters);
        const available = await assessmentAvailable();
        res.json({ incidents: incidents.map(i => presentIncident(i, available)) });
    });

    router.get('/incidents/:id', async (req, res) => {
        const incident = await getIncident(req.params.id);
        if (!incident) return res.status(404).json({ error: 'Incident not found' });
        res.json(presentIncident(incident, await assessmentAvailable()));
    });

    router.post('/incidents/:id/acknowledge', async (req, res) => {
        try {
            const incident = await acknowledgeIncident(req.params.id, req.get('X-Actor') || 'api:admin');
            res.json(presentIncident(incident));
        } catch (error) {
            const status = /not found/.test(error.message) ? 404 : 409;
            res.status(status).json({ error: error.message });
        }
    });

    router.post('/incidents/:id/resolve', async (req, res) => {
        try {
            const incident = await resolveIncident(req.params.id, req.get('X-Actor') || 'api:admin');
            res.json(presentIncident(incident));
        } catch (error) {
            const status = /not found/.test(error.message) ? 404 : 409;
            res.status(status).json({ error: error.message });
        }
    });

    // Resolve as not worth acting on: the same transition, recorded as dismissed.
    router.post('/incidents/:id/dismiss', async (req, res) => {
        try {
            const incident = await dismissIncident(req.params.id, req.get('X-Actor') || 'api:admin');
            res.json(presentIncident(incident));
        } catch (error) {
            const status = /not found/.test(error.message) ? 404 : 409;
            res.status(status).json({ error: error.message });
        }
    });

    // Regenerate the model's assessment (e.g. after switching models). Never
    // re-sends the alert.
    router.post('/incidents/:id/assessment', async (req, res) => {
        const row = await getIncident(req.params.id);
        if (!row) return res.status(404).json({ error: 'Incident not found' });
        if (!(await assessmentAvailable())) {
            return res.status(409).json({
                error: 'assessment_unavailable',
                hint: 'Configure a model and switch AI assessment on.',
            });
        }
        await enqueueAssessment({ kind: 'breach', id: req.params.id, notify: false, force: true });
        res.status(202).json({ queued: true });
    });

    // --- Vendor collection (detached, like the monitoring cycle) ------------

    router.get('/scan', async (_req, res) => {
        res.json(await queueState(QUEUES.BREACH_COLLECT));
    });

    router.post('/scan', async (_req, res) => {
        const { accepted, jobId } = await enqueue(QUEUES.BREACH_COLLECT);
        if (!accepted) {
            return res.status(409).json({
                error: 'A breach collection is already running',
                ...(await queueState(QUEUES.BREACH_COLLECT)),
            });
        }
        res.status(202).json({ accepted: true, jobId });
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
            incidents: result.incidents.map(i => presentIncident(i)),
        });
    });

    return router;
}
