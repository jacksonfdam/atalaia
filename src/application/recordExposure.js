import { createFinding } from '../infrastructure/breach/breachFindingStore.js';
import { upsertIncident, clearNotified, markNotified } from '../infrastructure/breach/incidentStore.js';
import { notifyBreachIncident } from '../infrastructure/notifiers/breachNotify.js';
import { enqueueAssessment } from './assessAndNotify.js';
import logger from '../infrastructure/logger.js';

/**
 * Turn proto-findings (from breachExposure) into persisted findings and
 * deduplicated incidents, and alert when an incident is new or escalates.
 *
 * Shared by both collection paths — manual import and the vendor collect cycle —
 * so "what matched" (breachExposure) stays apart from "what to do about it", the
 * way the vulnerability pipeline keeps exposure apart from alerting.
 *
 * Incidents fold by (asset, source): repeat sightings bump the record count and
 * escalate severity rather than spawning a new incident, keeping the operator's
 * list actionable. A first sighting, or a severity that rises, alerts; routine
 * repeats do not, so a busy feed cannot flood the channels.
 *
 * The alert itself is sent by the assess-and-notify job, which first writes the
 * model's assessment so the alert can carry it. If the queue cannot take the
 * job, the alert goes out directly — a down queue must not cost an alert.
 */

/**
 * Stable identity for an incident. By default one per monitored asset per
 * source. A source that knows what the sighting is about (a ransomware listing
 * by a group) supplies an incident key instead, so the same thing seen on
 * several sources folds into one incident, and a different thing on the same
 * source does not.
 */
function fingerprintFor(match) {
    return match.incidentKey ? `${match.assetId}:${match.incidentKey}` : `${match.assetId}:${match.sourceName}`;
}

function titleFor(match) {
    if (match.incidentTitle) return match.incidentTitle;
    const what = match.secret ? 'Leaked credentials for' : 'Exposure of';
    return `${what} ${match.assetValue} via ${match.sourceName}`;
}

/** The redacted summary stored on the incident and shown in alerts — no secret. */
function evidenceFor(match) {
    return {
        assetValue: match.assetValue,
        assetKind: match.assetKind,
        evidenceHint: match.evidenceHint,
        matchKind: match.matchKind,
        verdict: match.verdict,
        reason: match.reason,
        sourceRef: match.sourceRef,
        // The investigation that found it, so the alert page can show its context.
        ...(match.investigationId ? { investigationId: match.investigationId } : {}),
    };
}

/**
 * @param {import('./breachExposure.js').ProtoFinding[]} matches
 * @returns {Promise<{ findings: object[], incidents: object[] }>}
 */
export async function recordExposure(matches) {
    const findings = [];
    const incidents = [];
    const alerted = new Set();

    for (const match of matches) {
        const finding = await createFinding({
            assetId: match.assetId,
            assetKind: match.assetKind,
            assetValue: match.assetValue,
            sourceName: match.sourceName,
            sourceRef: match.sourceRef,
            matchKind: match.matchKind,
            verdict: match.verdict,
            reason: match.reason,
            evidenceHint: match.evidenceHint,
            evidence: match.rawEvidence,
            severity: match.severity,
            observedAt: new Date().toISOString(),
        });
        findings.push(finding);

        const fingerprint = fingerprintFor(match);
        const { incident, created, escalated, reopened } = await upsertIncident({
            fingerprint,
            title: titleFor(match),
            severity: match.severity,
            assetId: match.assetId,
            sourceName: match.sourceName,
            recordCount: 1,
            evidence: evidenceFor(match),
            // A ransomware listing is an event: the same group listing the
            // asset again after it was resolved is a new attack, not noise.
            reopenable: match.signal === 'ransomware_listing',
            discoveredAt: match.discoveredAt ?? null,
        });
        incidents.push(incident);

        // Alert once per incident per batch, on a new, escalating or reopened exposure.
        if ((created || escalated || reopened) && !alerted.has(fingerprint)) {
            alerted.add(fingerprint);
            await queueAlert(incident, { escalated: (escalated || reopened) && !created });
        }
    }

    return { findings, incidents };
}

/** Hand the incident to the assess-and-notify job, or alert directly if that fails. */
async function queueAlert(incident, { escalated }) {
    try {
        // An escalation is a new alert for an incident already announced.
        if (escalated) await clearNotified(incident.id);
        await enqueueAssessment({ kind: 'breach', id: incident.id, notify: true });
    } catch (err) {
        logger.warn({ err, incident: incident.id }, 'Could not queue the breach alert; sending it directly');
        try {
            // The direct send is still an alert: record it, so the console does
            // not show it as pending and a later job does not send it again.
            const channels = await notifyBreachIncident(incident);
            await markNotified(incident.id, channels);
        } catch (notifyErr) {
            logger.warn({ err: notifyErr, incident: incident.id }, 'Breach incident notification failed');
        }
    }
}
