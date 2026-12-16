import logger from '../infrastructure/logger.js';
import { enqueue } from '../infrastructure/queue/boss.js';
import { QUEUES } from '../infrastructure/queue/jobs.js';
import { getSetting } from '../infrastructure/settings.js';
import * as incidentStore from '../infrastructure/breach/incidentStore.js';
import * as dorkFindingStore from '../infrastructure/recon/dorkFindingStore.js';
import { getAsset } from '../infrastructure/breach/monitoredAssetStore.js';
import { notifyBreachIncident } from '../infrastructure/notifiers/breachNotify.js';
import { notifyReconFinding } from '../infrastructure/notifiers/reconNotify.js';
import { generateAssessment } from './assessFinding.js';

/**
 * One new breach incident or recon finding: write the model's assessment, then
 * send the alert with it.
 *
 * The alert never depends on the model. No model, a model switched off, a slow
 * or broken one — the alert still goes, just without the assessment. A queue
 * backed up behind a burst is bounded too: a job older than
 * aiAssessment.maxAlertDelaySeconds sends its alert first and assesses after,
 * for the console.
 *
 * notified_at is the send-once guard: a replayed job (a worker killed mid-way)
 * finds it set and sends nothing. A notifier that throws still sets it — the
 * channels are isolated inside the notifier, and a total failure retried in a
 * loop would only spam the ones that work.
 */

const KINDS = {
    breach: {
        load: id => incidentStore.getIncident(id),
        setAssessment: (id, a) => incidentStore.setAssessment(id, a),
        markNotified: id => incidentStore.markNotified(id),
        notify: row => notifyBreachIncident(row),
    },
    recon: {
        load: id => dorkFindingStore.getFinding(id),
        setAssessment: (id, a) => dorkFindingStore.setAssessment(id, a),
        markNotified: id => dorkFindingStore.markNotified(id),
        notify: row => notifyReconFinding(row),
    },
};

/**
 * Queue the job for a hit.
 * @param {{ kind: 'breach'|'recon', id: number|string, notify: boolean, force?: boolean }} job
 */
export async function enqueueAssessment({ kind, id, notify, force = false }) {
    return enqueue(QUEUES.INTEL_ASSESS_AND_NOTIFY, { kind, id, notify, force, enqueuedAt: Date.now() });
}

/**
 * @param {{ kind: 'breach'|'recon', id: number|string, notify: boolean, force?: boolean, enqueuedAt?: number }} job
 * @param {{ now?: () => number }} [deps]
 * @returns {Promise<{ assessed: boolean, notified: boolean, skipped?: string }>}
 */
export async function assessAndNotify({ kind, id, notify, force = false, enqueuedAt }, { now = () => Date.now() } = {}) {
    const ops = KINDS[kind];
    if (!ops) throw new Error(`Unknown assessment kind: ${kind}`);

    let row = await ops.load(id);
    if (!row) return { assessed: false, notified: false, skipped: 'gone' };
    if (notify && row.notifiedAt) return { assessed: false, notified: false, skipped: 'already notified' };

    const timeoutMs = (Number(await getSetting('aiAssessment.timeoutSeconds')) || 20) * 1000;
    const maxDelayMs = (Number(await getSetting('aiAssessment.maxAlertDelaySeconds')) || 60) * 1000;
    const asset = row.assetId ? await getAsset(row.assetId) : null;
    const needsAssessment = force || !row.assessment || Boolean(row.assessment.error);

    const assess = async current => {
        if (!needsAssessment) return { row: current, assessed: false };
        const assessment = await generateAssessment(kind, current, asset, { timeoutMs });
        if (!assessment) return { row: current, assessed: false };
        const updated = await ops.setAssessment(id, assessment);
        return { row: updated ?? { ...current, assessment }, assessed: true };
    };

    const send = async current => {
        try {
            await ops.notify(current);
        } catch (err) {
            logger.warn({ err, kind, id }, 'Alert failed after assessment');
        }
        await ops.markNotified(id);
    };

    const late = notify && Number.isFinite(enqueuedAt) && now() - enqueuedAt > maxDelayMs;
    if (late) {
        logger.info({ kind, id }, 'Assessment queue backed up: alerting without waiting');
        await send(row);
        const { assessed } = await assess(row);
        return { assessed, notified: true };
    }

    const result = await assess(row);
    row = result.row;
    if (notify) await send(row);
    return { assessed: result.assessed, notified: Boolean(notify) };
}
