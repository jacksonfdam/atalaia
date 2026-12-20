import express from 'express';
import { getSetting } from '../../infrastructure/settings.js';
import { listChecks, getCheck } from '../../infrastructure/recon/reconCheckStore.js';
import { latestRun } from '../../infrastructure/recon/reconRunStore.js';
import { CHECK_CATALOG } from '../../infrastructure/recon/checks/checkCatalog.js';
import { acknowledgeReconCheck, resolveReconCheck } from '../../application/triageReconCheck.js';
import { Status } from '../../domain/enums/Status.js';
import { enqueue, queueState } from '../../infrastructure/queue/boss.js';
import { QUEUES } from '../../infrastructure/queue/jobs.js';

/**
 * Recon checks (takeover and mail security), mounted inside the recon router
 * (so behind its feature flag).
 *
 * GET  /checks?assetId=&status=&severity=&checkId=   findings, the switch, the last run and its per-domain coverage
 * GET  /checks/:id                                    one finding
 * POST /checks/:id/acknowledge | resolve              triage (404 unknown, 409 bad transition)
 * GET  /checks/scan, POST                             progress / queue a run (202; 409 while one runs or while off)
 */

const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const isId = value => /^\d+$/.test(String(value));
const actor = req => req.get('X-Actor') || 'api:admin';

export function createReconChecksRoutes() {
    const router = express.Router();

    router.get('/checks', async (req, res) => {
        const { assetId, status, severity, checkId } = req.query;
        if (assetId !== undefined && !isId(assetId)) return res.status(400).json({ error: 'assetId must be an integer' });
        if (status !== undefined && !Object.values(Status).includes(status)) {
            return res.status(400).json({ error: `status must be one of ${Object.values(Status).join(', ')}` });
        }
        if (severity !== undefined && !SEVERITIES.includes(severity)) {
            return res.status(400).json({ error: `severity must be one of ${SEVERITIES.join(', ')}` });
        }
        if (checkId !== undefined && !(checkId in CHECK_CATALOG)) return res.status(400).json({ error: 'checkId is not a known check' });

        const [enabled, lastRun, checks] = await Promise.all([
            getSetting('reconMonitor.checksEnabled'),
            latestRun('checks'),
            listChecks({
                assetId: assetId === undefined ? null : Number(assetId),
                status: status ?? null,
                severity: severity ?? null,
                checkId: checkId ?? null,
            }),
        ]);
        res.json({ enabled: Boolean(enabled), lastRun, coverage: lastRun?.summary?.domains ?? {}, checks });
    });

    // Before /checks/:id, or "scan" would be read as an id.
    router.get('/checks/scan', async (_req, res) => {
        res.json(await queueState(QUEUES.RECON_CHECKS));
    });

    router.post('/checks/scan', async (_req, res) => {
        if (!(await getSetting('reconMonitor.checksEnabled'))) {
            return res.status(409).json({
                error: 'Recon checks are off',
                hint: 'Turn them on in Settings, or set RECON_CHECKS_ENABLED.',
            });
        }
        const { accepted, jobId } = await enqueue(QUEUES.RECON_CHECKS);
        if (!accepted) {
            return res.status(409).json({ error: 'A checks run is already queued or running', ...(await queueState(QUEUES.RECON_CHECKS)) });
        }
        res.status(202).json({ accepted: true, jobId });
    });

    router.get('/checks/:id', async (req, res) => {
        const check = isId(req.params.id) ? await getCheck(req.params.id) : null;
        if (!check) return res.status(404).json({ error: `Recon check ${req.params.id} not found` });
        res.json(check);
    });

    const triage = action => async (req, res) => {
        if (!isId(req.params.id)) return res.status(404).json({ error: `Recon check ${req.params.id} not found` });
        try {
            res.json(await action(req.params.id, actor(req)));
        } catch (error) {
            res.status(/not found/.test(error.message) ? 404 : 409).json({ error: error.message });
        }
    };
    router.post('/checks/:id/acknowledge', triage(acknowledgeReconCheck));
    router.post('/checks/:id/resolve', triage(resolveReconCheck));

    return router;
}
