import { query, queryAll, queryOne } from '../db/pool.js';
import { likePattern } from '../db/likePattern.js';
import { encrypt, decrypt, canEncrypt } from '../crypto.js';
import { Status } from '../../domain/enums/Status.js';
import DorkFinding from '../../domain/entities/DorkFinding.js';
import logger from '../logger.js';

/**
 * Persistence for dork findings.
 *
 * A result snippet can be a plaintext credential, so it is encrypted at rest
 * (evidence_cipher) and only ever returned decrypted through an explicit reveal
 * call — never in a list, never in a log. The entity carries only the masked hint.
 *
 * Re-sightings upsert on (asset_id, template_id, url): a standing exposure seen
 * again bumps observed_at and leaves status, acknowledged_at and resolved_at
 * alone, so an operator's triage survives every scan and a RESOLVED finding does
 * not reopen. `inserted` tells the caller whether this was a genuinely new
 * exposure (worth an alert) or a repeat.
 */

/**
 * A content-free hint for a result snippet. Unlike maskSecret (last-4, safe for a
 * long API key), a dork snippet's tail is often the secret value itself
 * (`KEY=value`, `user:pass`), so revealing any of it would leak a short
 * credential. The hint carries only the length, enough for an operator to tell
 * two findings apart without exposing a single character of the match.
 * @param {string} snippet
 */
function redactSnippet(snippet) {
    return `•••• (${String(snippet).length} chars)`;
}

// The template's fix, read through the finding's template so it is never copied
// into (and never goes stale in) the findings table.
const WITH_REMEDIATION = '(SELECT t.remediation FROM dork_templates t WHERE t.id = f.template_id) AS remediation';

function toEntity(row) {
    if (!row) return null;
    return new DorkFinding({
        id: row.id,
        assetId: row.asset_id,
        assetValue: row.asset_value,
        templateId: row.template_id,
        category: row.category,
        provider: row.provider,
        url: row.url,
        title: row.title,
        evidenceHint: row.evidence_hint,
        verdict: row.verdict,
        reason: row.reason,
        severity: row.severity,
        status: row.status,
        firstObservedAt: row.first_observed_at,
        observedAt: row.observed_at,
        assessment: row.assessment,
        notifiedAt: row.notified_at,
        notifiedChannels: row.notified_channels,
        remediation: row.remediation,
        createdAt: row.created_at,
    });
}

/**
 * Insert a finding, or record a re-sighting of an existing one.
 *
 * @param {object} input assetId, assetValue, templateId, category, provider, url,
 *   title, snippet (raw, encrypted here), verdict, reason, severity
 * @returns {Promise<{ finding: DorkFinding, inserted: boolean }>}
 */
export async function upsertFinding(input) {
    let cipher = null;
    let hint = null;
    if (input.snippet) {
        hint = redactSnippet(input.snippet);
        if (canEncrypt()) {
            cipher = encrypt(input.snippet);
        } else {
            logger.warn({ provider: input.provider }, 'No encryption key: storing dork finding without encrypted evidence');
        }
    }

    // xmax = 0 on a fresh INSERT, non-zero when ON CONFLICT took the UPDATE path:
    // the one reliable way to tell a new exposure from a re-sighting. The UPDATE
    // touches observed_at only — status and the audit timestamps are the
    // operator's, and a repeat sighting must not disturb them.
    const row = await queryOne(
        `INSERT INTO dork_findings
            (asset_id, asset_value, template_id, category, provider, url, title,
             evidence_cipher, evidence_hint, verdict, reason, severity)
         VALUES
            (@assetId, @assetValue, @templateId, @category, @provider, @url, @title,
             @cipher, @hint, @verdict, @reason, @severity)
         ON CONFLICT (asset_id, template_id, url) DO UPDATE SET observed_at = now()
         RETURNING *, (xmax = 0) AS inserted`,
        {
            assetId: input.assetId,
            assetValue: input.assetValue,
            templateId: input.templateId,
            category: input.category ?? null,
            provider: input.provider,
            url: input.url,
            title: input.title ?? null,
            cipher,
            hint,
            verdict: input.verdict ?? 'match',
            reason: input.reason ?? null,
            severity: input.severity ?? 'UNKNOWN',
        }
    );

    return { finding: toEntity(row), inserted: row.inserted === true };
}

/**
 * @param {{ assetId?, category?, severity?, status?, limit?, firstObservedSince? }} [options]
 * @returns {Promise<DorkFinding[]>}
 */
export async function listFindings({ assetId = null, category = null, severity = null, status = null, limit = 200, firstObservedSince = null } = {}) {
    const clauses = [];
    const params = { limit };
    if (firstObservedSince !== null) { clauses.push('f.first_observed_at >= @firstObservedSince'); params.firstObservedSince = firstObservedSince; }
    if (assetId !== null) { clauses.push('f.asset_id = @assetId'); params.assetId = assetId; }
    if (category) { clauses.push('f.category = @category'); params.category = category; }
    if (severity) { clauses.push('f.severity = @severity'); params.severity = severity; }
    if (status) { clauses.push('f.status = @status'); params.status = status; }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(
        `SELECT f.*, ${WITH_REMEDIATION} FROM dork_findings f ${where} ORDER BY f.observed_at DESC LIMIT @limit`,
        params
    );
    return rows.map(toEntity);
}

/**
 * Findings whose URL, page title, domain or masked evidence hint contains the
 * term. The encrypted snippet is never searched.
 * @param {string} term
 * @param {{ assetId?: number|null, limit?: number }} [options]
 * @returns {Promise<DorkFinding[]>}
 */
export async function searchFindings(term, { assetId = null, limit = 10 } = {}) {
    const params = { pattern: likePattern(term), limit };
    const scope = assetId === null ? '' : 'AND f.asset_id = @assetId';
    if (assetId !== null) params.assetId = assetId;
    const rows = await queryAll(
        `SELECT f.*, ${WITH_REMEDIATION} FROM dork_findings f
          WHERE (f.url ILIKE @pattern ESCAPE '\\'
                 OR f.title ILIKE @pattern ESCAPE '\\'
                 OR f.asset_value ILIKE @pattern ESCAPE '\\'
                 OR f.evidence_hint ILIKE @pattern ESCAPE '\\')
                ${scope}
          ORDER BY f.observed_at DESC, f.id DESC
          LIMIT @limit`,
        params
    );
    return rows.map(toEntity);
}

/** @param {number|string} id @returns {Promise<DorkFinding|null>} */
export async function getFinding(id) {
    return toEntity(await queryOne(`SELECT f.*, ${WITH_REMEDIATION} FROM dork_findings f WHERE f.id = @id`, { id }));
}

/**
 * Transition a finding's status, stamping the matching audit timestamp.
 * @param {number|string} id @param {string} status @returns {Promise<DorkFinding|null>}
 */
export async function setStatus(id, status) {
    const sets = ['status = @status'];
    if (status === Status.ACKNOWLEDGED) sets.push('acknowledged_at = now()');
    if (status === Status.RESOLVED) sets.push('resolved_at = now()');
    const row = await queryOne(
        `UPDATE dork_findings SET ${sets.join(', ')} WHERE id = @id RETURNING *`,
        { id, status }
    );
    return toEntity(row);
}

/** Per-severity counts for the dashboard. @returns {Promise<Record<string, number>>} */
export async function findingCountsBySeverity() {
    const rows = await queryAll('SELECT severity, count(*)::int AS n FROM dork_findings GROUP BY severity');
    return Object.fromEntries(rows.map(r => [r.severity, r.n]));
}

/**
 * The decrypted snippet for one finding — the only path that returns a secret,
 * for a deliberate operator reveal. Null when nothing is stored or the key changed.
 * @param {number|string} id @returns {Promise<string|null>}
 */
export async function revealEvidence(id) {
    const row = await queryOne('SELECT evidence_cipher FROM dork_findings WHERE id = @id', { id });
    if (!row?.evidence_cipher) return null;
    try {
        return decrypt(row.evidence_cipher);
    } catch (err) {
        logger.error({ err, findingId: id }, 'Failed to decrypt dork finding evidence');
        return null;
    }
}

/**
 * Store the model's assessment (or the error that replaced it). Context only:
 * severity and status are never touched here.
 * @param {number|string} id
 * @param {object} assessment
 * @returns {Promise<DorkFinding|null>}
 */
export async function setAssessment(id, assessment) {
    const row = await queryOne(
        'UPDATE dork_findings SET assessment = @assessment::jsonb WHERE id = @id RETURNING *',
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
        'UPDATE dork_findings SET notified_at = now(), notified_channels = @channels::jsonb WHERE id = @id',
        { id, channels: channels === null ? null : JSON.stringify(channels) }
    );
}
