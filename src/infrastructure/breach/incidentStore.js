import { query, queryAll, queryOne } from '../db/pool.js';
import { likePattern } from '../db/likePattern.js';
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
        resolution: row.resolution,
        assessment: row.assessment,
        notifiedAt: row.notified_at,
        notifiedChannels: row.notified_channels,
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
 * @param {boolean} [input.reopenable] A resolved incident of this kind comes
 *        back when the thing it is about happens again (a ransomware listing)
 * @param {string|null} [input.discoveredAt] When the source says it happened
 * @returns {Promise<{ incident: Incident, created: boolean, escalated: boolean, reopened: boolean }>}
 *          escalated: an existing incident's severity rose this time.
 *          reopened: a resolved incident is open again.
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
        return { incident: toEntity(row), created: true, escalated: false, reopened: false };
    }

    const reopened = Boolean(input.reopenable) && existing.status === 'RESOLVED' && happenedAgain(existing, input);

    const nextSeverity = higherSeverity(existing.severity, input.severity ?? Severity.UNKNOWN);
    const escalated = (SEVERITY_RANK[nextSeverity] ?? 0) > (SEVERITY_RANK[existing.severity] ?? 0);

    const row = await queryOne(
        `UPDATE breach_incidents
            SET last_seen_at = now(),
                record_count = record_count + @recordCount,
                severity = @severity,
                -- Merged, not replaced: a later sighting from another source keeps
                -- what an earlier one recorded (the investigation that found it).
                evidence = COALESCE(evidence, '{}'::jsonb) || @evidence::jsonb,
                title = CASE WHEN @reopened THEN @title ELSE title END,
                status = CASE WHEN @reopened THEN 'OPEN' ELSE status END,
                status_changed_by = CASE WHEN @reopened THEN 'atalaia' ELSE status_changed_by END,
                status_changed_at = CASE WHEN @reopened THEN now() ELSE status_changed_at END,
                resolved_at = CASE WHEN @reopened THEN NULL ELSE resolved_at END,
                resolution = CASE WHEN @reopened THEN NULL ELSE resolution END,
                updated_at = now()
          WHERE id = @id
          RETURNING *`,
        {
            id: existing.id,
            recordCount: input.recordCount ?? 1,
            severity: nextSeverity,
            evidence: JSON.stringify(input.evidence ?? {}),
            reopened,
            title: input.title,
        }
    );
    return { incident: toEntity(row), created: false, escalated, reopened };
}

const QUIET_DAYS_BEFORE_REOPEN = 30;

/**
 * A resolved incident's subject happened again: the source dates the sighting
 * after the resolution, or it is seen after a month of silence. A listing that
 * simply stays up keeps being re-seen, so it never goes quiet and never reopens.
 */
function happenedAgain(existing, input) {
    const discovered = input.discoveredAt ? new Date(input.discoveredAt) : null;
    const resolvedAt = existing.resolved_at ? new Date(existing.resolved_at) : null;
    if (discovered && resolvedAt && !Number.isNaN(discovered.getTime()) && discovered > resolvedAt) return true;
    const lastSeen = new Date(existing.last_seen_at);
    return Date.now() - lastSeen.getTime() >= QUIET_DAYS_BEFORE_REOPEN * 86_400_000;
}

/** @param {number|string} id @returns {Promise<Incident|null>} */
export async function getIncident(id) {
    const row = await queryOne('SELECT * FROM breach_incidents WHERE id = @id', { id });
    return toEntity(row);
}

// The kind is the fingerprint's second segment (see IncidentKind): matched in
// SQL with the same rule, so the filter and the presenter cannot disagree.
const KIND_SQL = "split_part(fingerprint, ':', 2)";

const ORDER = {
    // Newest activity first.
    recent: 'last_seen_at DESC, id DESC',
    // What needs action first: the worst severity, then open before
    // acknowledged before resolved, then the newest.
    severity: `CASE severity WHEN 'CRITICAL' THEN 4 WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 1 ELSE 0 END DESC,
               CASE status WHEN 'OPEN' THEN 0 WHEN 'ACKNOWLEDGED' THEN 1 ELSE 2 END,
               last_seen_at DESC, id DESC`,
};

/**
 * @param {{ status?: string|null, severity?: string|null, sourceName?: string|null, assetId?: number|null,
 *           kind?: 'darkweb'|'ransomware'|'other'|null, kinds?: string[]|null, sort?: 'recent'|'severity', limit?: number,
 *           firstSeenSince?: string|Date|null, resolution?: 'fixed'|'dismissed'|null }} [options]
 * @returns {Promise<Incident[]>}
 */
export async function listIncidents({
    status = null,
    severity = null,
    sourceName = null,
    assetId = null,
    kind = null,
    kinds = null,
    sort = 'recent',
    limit = 200,
    firstSeenSince = null,
    resolution = null,
} = {}) {
    const clauses = [];
    const params = { limit };
    if (status !== null) { clauses.push('status = @status'); params.status = status; }
    if (severity !== null) { clauses.push('severity = @severity'); params.severity = severity; }
    if (sourceName !== null) { clauses.push('source_name = @sourceName'); params.sourceName = sourceName; }
    if (assetId !== null) { clauses.push('asset_id = @assetId'); params.assetId = assetId; }
    const wanted = kinds ?? (kind === null ? null : [kind]);
    if (wanted !== null && wanted.length > 0) {
        const named = wanted.filter(k => k !== 'other');
        const either = [];
        if (named.length > 0) { either.push(`${KIND_SQL} = ANY(@kinds)`); params.kinds = named; }
        if (wanted.includes('other')) either.push(`${KIND_SQL} NOT IN ('darkweb', 'ransomware')`);
        clauses.push(`(${either.join(' OR ')})`);
    }
    if (firstSeenSince !== null) { clauses.push('first_seen_at >= @firstSeenSince'); params.firstSeenSince = firstSeenSince; }
    if (resolution !== null) { clauses.push('resolution = @resolution'); params.resolution = resolution; }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(
        `SELECT * FROM breach_incidents ${where} ORDER BY ${ORDER[sort] ?? ORDER.recent} LIMIT @limit`,
        params
    );
    return rows.map(toEntity);
}

/**
 * Incidents whose title, monitored value, masked evidence hint or source name
 * contains the term. Only what is already shown in the console is searched:
 * the encrypted evidence never is.
 * @param {string} term
 * @param {{ assetId?: number|null, limit?: number }} [options]
 * @returns {Promise<Incident[]>}
 */
export async function searchIncidents(term, { assetId = null, limit = 10 } = {}) {
    const params = { pattern: likePattern(term), limit };
    const scope = assetId === null ? '' : 'AND asset_id = @assetId';
    if (assetId !== null) params.assetId = assetId;
    const rows = await queryAll(
        `SELECT * FROM breach_incidents
          WHERE (title ILIKE @pattern ESCAPE '\\'
                 OR evidence->>'assetValue' ILIKE @pattern ESCAPE '\\'
                 OR evidence->>'evidenceHint' ILIKE @pattern ESCAPE '\\'
                 OR source_name ILIKE @pattern ESCAPE '\\')
                ${scope}
          ORDER BY last_seen_at DESC, id DESC
          LIMIT @limit`,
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
 * @param {{ status: string, statusChangedBy: string, statusChangedAt: string, resolvedAt?: string|null, resolution?: string|null }} patch
 * @returns {Promise<Incident|null>}
 */
export async function updateIncidentStatus(id, patch) {
    const row = await queryOne(
        `UPDATE breach_incidents
            SET status = @status,
                status_changed_by = @statusChangedBy,
                status_changed_at = @statusChangedAt,
                resolved_at = @resolvedAt,
                resolution = @resolution,
                updated_at = now()
          WHERE id = @id
          RETURNING *`,
        {
            id,
            status: patch.status,
            statusChangedBy: patch.statusChangedBy,
            statusChangedAt: patch.statusChangedAt,
            resolvedAt: patch.resolvedAt ?? null,
            resolution: patch.resolution ?? null,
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

/**
 * Record that the alert went out — the assess-and-notify send-once guard — and
 * which channels it reached.
 * @param {number|string} id
 * @param {Array<{ channel: string, ok: boolean }>|null} [channels] - null when unknown
 */
export async function markNotified(id, channels = null) {
    await query(
        'UPDATE breach_incidents SET notified_at = now(), notified_channels = @channels::jsonb WHERE id = @id',
        { id, channels: channels === null ? null : JSON.stringify(channels) }
    );
}

/** Allow one more alert (an escalation). @param {number|string} id */
export async function clearNotified(id) {
    await query('UPDATE breach_incidents SET notified_at = NULL, notified_channels = NULL WHERE id = @id', { id });
}
