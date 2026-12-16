import { query, queryAll, queryOne } from '../db/pool.js';
import Incident from '../../domain/entities/Incident.js';
import { Severity } from '../../domain/enums/Severity.js';

/**
 * Persistence for breach incidents — the deduplicated unit an operator acts on.
 *
 * Dedup is by `fingerprint`: a repeat sighting of the same leak bumps
 * last_seen_at and record_count and escalates (never downgrades) severity,
 * rather than opening a second incident.
 */

const SEVERITY_RANK = {
    [Severity.CRITICAL]: 4,
    [Severity.HIGH]: 3,
    [Severity.MEDIUM]: 2,
    [Severity.LOW]: 1,
    [Severity.UNKNOWN]: 0,
};

function higherSeverity(a, b) {
    return (SEVERITY_RANK[a] ?? 0) >= (SEVERITY_RANK[b] ?? 0) ? a : b;
}

function toEntity(row) {
    if (!row) return null;
    return new Incident({
        id: row.id,
        fingerprint: row.fingerprint,
        title: row.title,
        severity: row.severity,
        status: row.status,
        assetId: row.asset_id,
        sourceName: row.source_name,
        recordCount: row.record_count,
        evidence: row.evidence,
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
        statusChangedBy: row.status_changed_by,
        statusChangedAt: row.status_changed_at,
        resolvedAt: row.resolved_at,
        assessment: row.assessment,
        notifiedAt: row.notified_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    });
}

/**
 * Create an incident, or fold a new sighting into the existing one with the same
 * fingerprint. The collect job holds an exclusive lock, so the read-then-write
 * here races nothing in practice.
 *
 * @param {object} input
 * @param {string} input.fingerprint
 * @param {string} input.title
 * @param {string} input.severity
 * @param {number} [input.assetId]
 * @param {string} [input.sourceName]
 * @param {number} [input.recordCount]
 * @param {object} [input.evidence]  Redacted summary only
 * @returns {Promise<{ incident: Incident, created: boolean, escalated: boolean }>}
 *          escalated: an existing incident's severity rose this time.
 */
export async function upsertIncident(input) {
    const existing = await queryOne(
        'SELECT * FROM breach_incidents WHERE fingerprint = @fingerprint',
        { fingerprint: input.fingerprint }
    );

    if (!existing) {
        const row = await queryOne(
            `INSERT INTO breach_incidents
                (fingerprint, title, severity, asset_id, source_name, record_count, evidence)
             VALUES
                (@fingerprint, @title, @severity, @assetId, @sourceName, @recordCount, @evidence)
             RETURNING *`,
            {
                fingerprint: input.fingerprint,
                title: input.title,
                severity: input.severity ?? Severity.UNKNOWN,
                assetId: input.assetId ?? null,
                sourceName: input.sourceName ?? null,
                recordCount: input.recordCount ?? 1,
                evidence: JSON.stringify(input.evidence ?? {}),
            }
        );
        return { incident: toEntity(row), created: true, escalated: false };
    }

    const nextSeverity = higherSeverity(existing.severity, input.severity ?? Severity.UNKNOWN);
    const escalated = (SEVERITY_RANK[nextSeverity] ?? 0) > (SEVERITY_RANK[existing.severity] ?? 0);

    const row = await queryOne(
        `UPDATE breach_incidents
            SET last_seen_at = now(),
                record_count = record_count + @recordCount,
                severity = @severity,
                evidence = @evidence,
                updated_at = now()
          WHERE id = @id
          RETURNING *`,
        {
            id: existing.id,
            recordCount: input.recordCount ?? 1,
            severity: nextSeverity,
            evidence: JSON.stringify(input.evidence ?? existing.evidence ?? {}),
        }
    );
    return { incident: toEntity(row), created: false, escalated };
}

/** @param {number|string} id @returns {Promise<Incident|null>} */
export async function getIncident(id) {
    const row = await queryOne('SELECT * FROM breach_incidents WHERE id = @id', { id });
    return toEntity(row);
}

/**
 * @param {{ status?: string, limit?: number }} [options]
 * @returns {Promise<Incident[]>}
 */
export async function listIncidents({ status = null, limit = 200, firstSeenSince = null } = {}) {
    const clauses = [];
    const params = { limit };
    if (status !== null) { clauses.push('status = @status'); params.status = status; }
    if (firstSeenSince !== null) { clauses.push('first_seen_at >= @firstSeenSince'); params.firstSeenSince = firstSeenSince; }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(
        `SELECT * FROM breach_incidents ${where} ORDER BY last_seen_at DESC LIMIT @limit`,
        params
    );
    return rows.map(toEntity);
}

/**
 * Incident counts for the dashboard, by status and by severity, in one pass.
 * @returns {Promise<{ total: number, byStatus: Record<string,number>, bySeverity: Record<string,number> }>}
 */
export async function incidentCounts() {
    const rows = await queryAll(
        'SELECT status, severity, count(*)::int AS n FROM breach_incidents GROUP BY status, severity'
    );
    const summary = { total: 0, byStatus: {}, bySeverity: {} };
    for (const row of rows) {
        summary.total += row.n;
        summary.byStatus[row.status] = (summary.byStatus[row.status] ?? 0) + row.n;
        summary.bySeverity[row.severity] = (summary.bySeverity[row.severity] ?? 0) + row.n;
    }
    return summary;
}

/**
 * Persist status-change fields after an entity transition. Mirrors the
 * vulnerability cache's `update`: the use case guards the transition, this just
 * writes the result.
 *
 * @param {number|string} id
 * @param {{ status: string, statusChangedBy: string, statusChangedAt: string, resolvedAt?: string|null }} patch
 * @returns {Promise<Incident|null>}
 */
export async function updateIncidentStatus(id, patch) {
    const row = await queryOne(
        `UPDATE breach_incidents
            SET status = @status,
                status_changed_by = @statusChangedBy,
                status_changed_at = @statusChangedAt,
                resolved_at = @resolvedAt,
                updated_at = now()
          WHERE id = @id
          RETURNING *`,
        {
            id,
            status: patch.status,
            statusChangedBy: patch.statusChangedBy,
            statusChangedAt: patch.statusChangedAt,
            resolvedAt: patch.resolvedAt ?? null,
        }
    );
    return toEntity(row);
}

/**
 * Store the model's assessment (or the error that replaced it). Context only:
 * severity and status are never touched here.
 * @param {number|string} id
 * @param {object} assessment
 * @returns {Promise<Incident|null>}
 */
export async function setAssessment(id, assessment) {
    const row = await queryOne(
        'UPDATE breach_incidents SET assessment = @assessment::jsonb WHERE id = @id RETURNING *',
        { id, assessment: JSON.stringify(assessment) }
    );
    return toEntity(row);
}

/** Record that the alert went out — the assess-and-notify send-once guard. @param {number|string} id */
export async function markNotified(id) {
    await query('UPDATE breach_incidents SET notified_at = now() WHERE id = @id', { id });
}

/** Allow one more alert (an escalation). @param {number|string} id */
export async function clearNotified(id) {
    await query('UPDATE breach_incidents SET notified_at = NULL WHERE id = @id', { id });
}
