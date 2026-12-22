import express from 'express';
import { getSetting } from '../../infrastructure/settings.js';
import { listSurface, listChanges } from '../../infrastructure/recon/surfaceStore.js';
import { latestRun, recentRuns } from '../../infrastructure/recon/reconRunStore.js';
import {
    describeSurfaceSources,
    isSurfaceSource,
    setSurfaceSourceEnabled,
    surfaceSourceTakesKey,
    SURFACE_KINDS,
    ARCHIVE_KINDS,
} from '../../infrastructure/recon/surfaceSourceRegistry.js';
import { saveProviderConfig, isEnvLocked } from '../../infrastructure/recon/searchProviderConfig.js';
import { enqueue, queueState } from '../../infrastructure/queue/boss.js';
import { QUEUES } from '../../infrastructure/queue/jobs.js';

/**
 * The Recon Monitor's runs and attack surface, mounted inside the recon router
 * (so behind its feature flag).
 *
 * GET  /runs?kind=dork|surface|checks  the latest finished runs
 * GET  /surface?assetId=&changed=   the surface now; `changed=true` keeps only
 *                                   what the last run added, and lists what it removed
 * GET  /surface/changes?assetId=    the change history
 * GET  /surface/sources             the passive sources and their state
 * PUT  /surface/sources/:name       { enabled?, apiKey? }
 * GET  /surface/scan, POST          progress / queue a collection (202; 409 while one runs or while off)
 */

const optionalInt = value => (value === undefined || value === '' ? null : Number(value));

export function createReconSurfaceRoutes() {
    const router = express.Router();

    router.get('/runs', async (req, res) => {
        const kind = req.query.kind ?? 'dork';
        if (!['dork', 'surface', 'checks'].includes(kind)) return res.status(400).json({ error: 'kind must be dork, surface or checks' });
        const limit = optionalInt(req.query.limit) ?? 5;
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) return res.status(400).json({ error: 'limit must be between 1 and 50' });
        res.json({ runs: await recentRuns(kind, { limit }) });
    });

    router.get('/surface', async (req, res) => {
        const assetId = optionalInt(req.query.assetId);
        if (assetId !== null && !Number.isInteger(assetId)) return res.status(400).json({ error: 'assetId must be an integer' });
        const kind = req.query.kind ?? null;
        if (kind !== null && !SURFACE_KINDS.includes(kind)) return res.status(400).json({ error: `kind must be one of ${SURFACE_KINDS.join(', ')}` });
        const changedOnly = req.query.changed === 'true';

        const [enabled, lastRun, items] = await Promise.all([
            getSetting('reconMonitor.surfaceEnabled'),
            latestRun('surface'),
            listSurface({ assetId, kind }),
        ]);
        // Whether an archived host is also a current subdomain is decided against every
        // subdomain, not the (possibly changed-only) list returned below.
        const live = items.some(item => item.kind === 'archived_host')
            ? new Set((await listSurface({ assetId, kind: 'subdomain' })).map(item => `${item.assetId}\u0000${item.value}`))
            : new Set();
        const presented = items.map(item => ({
            ...item,
            isNew: Boolean(lastRun && item.firstSeenRunId === lastRun.id),
            ...(item.kind === 'archived_host' ? { alsoLive: live.has(`${item.assetId}\u0000${item.value}`) } : {}),
        }));
        // Asked of the database, not filtered from a window of the newest changes: a big
        // batch of additions on one domain must not push another domain's removals out.
        const removed = lastRun
            ? await listChanges({ assetId, runId: lastRun.id, change: 'removed', limit: 1000 }).then(rows =>
                  rows.filter(c => kind === null || c.kind === kind)
              )
            : [];
        res.json({
            enabled: Boolean(enabled),
            lastRun,
            items: changedOnly ? presented.filter(item => item.isNew) : presented,
            removed,
        });
    });

    router.get('/surface/changes', async (req, res) => {
        const assetId = optionalInt(req.query.assetId);
        if (assetId !== null && !Number.isInteger(assetId)) return res.status(400).json({ error: 'assetId must be an integer' });
        const limit = optionalInt(req.query.limit) ?? 200;
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000) return res.status(400).json({ error: 'limit must be between 1 and 1000' });
        // An archive's additions (hundreds on a first run) would push the live changes out of the
        // window, so they come only on request.
        const excludeKinds = req.query.archived === 'true' ? [] : ARCHIVE_KINDS;
        res.json({ changes: await listChanges({ assetId, excludeKinds, limit }) });
    });

    router.get('/surface/sources', async (_req, res) => {
        res.json({
            enabled: Boolean(await getSetting('reconMonitor.surfaceEnabled')),
            sources: await describeSurfaceSources(),
        });
    });

    // Turn a source on or off, and store (or clear) its key. A key pinned by
    // the environment is refused with 409, like the search providers.
    router.put('/surface/sources/:name', async (req, res) => {
        const name = req.params.name.toLowerCase();
        if (!isSurfaceSource(name)) return res.status(404).json({ error: `Unknown surface source: ${name}` });
        const { enabled, apiKey } = req.body ?? {};
        if (enabled !== undefined && typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be a boolean' });

        if (apiKey !== undefined) {
            if (!surfaceSourceTakesKey(name)) return res.status(400).json({ error: `${name} takes no key` });
            if (isEnvLocked(name)) {
                return res.status(409).json({
                    error: 'This key is pinned by an environment variable',
                    locked: true,
                    hint: `Unset ${name.toUpperCase()}_API_KEY to manage it here.`,
                });
            }
            try {
                await saveProviderConfig(name, { apiKey }, req.get('X-Actor') || 'api');
            } catch (error) {
                return res.status(400).json({ error: error.message });
            }
        }
        if (enabled !== undefined) await setSurfaceSourceEnabled(name, enabled, req.get('X-Actor') || 'api');
        res.json((await describeSurfaceSources()).find(source => source.name === name));
    });

    router.get('/surface/scan', async (_req, res) => {
        res.json(await queueState(QUEUES.RECON_SURFACE));
    });

    router.post('/surface/scan', async (_req, res) => {
        if (!(await getSetting('reconMonitor.surfaceEnabled'))) {
            return res.status(409).json({
                error: 'Attack surface collection is off',
                hint: 'Turn it on in Settings, or set RECON_SURFACE_ENABLED.',
            });
        }
        const { accepted, jobId } = await enqueue(QUEUES.RECON_SURFACE);
        if (!accepted) {
            return res.status(409).json({ error: 'A surface collection is already running', ...(await queueState(QUEUES.RECON_SURFACE)) });
        }
        res.status(202).json({ accepted: true, jobId });
    });

    return router;
}
