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
 * or broken one — the alert still goes, just without the assessment, and so
 * does a store error while writing it. A queue backed up behind a burst is
 * bounded too: a job older than aiAssessment.maxAlertDelaySeconds sends its
 * alert at once and hands the assessment to a later, low-priority job, so no
 * alert in the backlog waits on the model. Jobs that alert go ahead of
 * console-only ones (regenerate, below-threshold findings).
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
        markNotified: (id, channels) => incidentStore.markNotified(id, channels),
        notify: row => notifyBreachIncident(row),
    },
    recon: {
        load: id => dorkFindingStore.getFinding(id),
        setAssessment: (id, a) => dorkFindingStore.setAssessment(id, a),
        markNotified: (id, channels) => dorkFindingStore.markNotified(id, channels),
        notify: row => notifyReconFinding(row),
    },
};

const ALERT_PRIORITY = 10;
const CONSOLE_PRIORITY = 0;

/**
 * Queue the job for a hit.
 * @param {{ kind: 'breach'|'recon', id: number|string, notify: boolean, force?: boolean }} job
 */
export async function enqueueAssessment({ kind, id, notify, force = false }) {
    const result = await enqueue(
        QUEUES.INTEL_ASSESS_AND_NOTIFY,
        { kind, id, notify, force, enqueuedAt: Date.now() },
        { priority: notify ? ALERT_PRIORITY : CONSOLE_PRIORITY }
    );
    // A refused job is an alert that would never go: callers fall back to a
    // direct send, so say so rather than return quietly.
    if (!result?.accepted) throw new Error(`assessment job refused for ${kind} ${id}`);
    return result;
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
        try {
            const assessment = await generateAssessment(kind, current, asset, { timeoutMs });
            if (!assessment) return { row: current, assessed: false };
            const updated = await ops.setAssessment(id, assessment);
            return { row: updated ?? { ...current, assessment }, assessed: true };
        } catch (err) {
            logger.warn({ err, kind, id }, 'Assessment failed: alerting without it');
            return { row: current, assessed: false };
        }
    };

    const send = async current => {
        // null when the notifier threw outright: which channels it reached is unknown.
        let channels = null;
        try {
            const delivered = await ops.notify(current);
            channels = Array.isArray(delivered) ? delivered : null;
        } catch (err) {
            logger.warn({ err, kind, id }, 'Alert failed after assessment');
        }
        await ops.markNotified(id, channels);
    };

    const late = notify && Number.isFinite(enqueuedAt) && now() - enqueuedAt > maxDelayMs;
    if (late) {
        logger.info({ kind, id }, 'Assessment queue backed up: alerting without waiting');
        await send(row);
        if (needsAssessment) {
            await enqueue(
                QUEUES.INTEL_ASSESS_AND_NOTIFY,
                { kind, id, notify: false, force: false, enqueuedAt: now() },
                { priority: CONSOLE_PRIORITY }
            ).catch(err => logger.warn({ err, kind, id }, 'Could not queue the deferred assessment'));
        }
        return { assessed: false, notified: true };
    }

    const result = await assess(row);
    row = result.row;
    if (notify) await send(row);
    return { assessed: result.assessed, notified: Boolean(notify) };
}
