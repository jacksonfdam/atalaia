import { query, queryAll, queryOne } from '../db/pool.js';
import { encrypt, decrypt, canEncrypt } from '../crypto.js';
import BreachFinding from '../../domain/entities/BreachFinding.js';
import logger from '../logger.js';

/**
 * Persistence for breach findings.
 *
 * The matched content can be a plaintext credential, so it is encrypted at rest
 * (evidence_cipher) and only ever returned decrypted through an explicit reveal
 * call — never in a list, never in a log. Callers persist a `finding` plus the
 * raw `evidence` string; the store handles encryption and masking.
 */

function toEntity(row) {
    if (!row) return null;
    return new BreachFinding({
        id: row.id,
        assetId: row.asset_id,
        assetKind: row.asset_kind,
        assetValue: row.asset_value,
        sourceName: row.source_name,
        sourceRef: row.source_ref,
        matchKind: row.match_kind,
        verdict: row.verdict,
        reason: row.reason,
        evidenceHint: row.evidence_hint,
        severity: row.severity,
        observedAt: row.observed_at,
        createdAt: row.created_at,
    });
}

/**
 * Persist a finding. The raw matched text is encrypted; the masked hint is what
 * the API and alerts show.
 *
 * @param {object} finding
 * @param {number} finding.assetId
 * @param {string} finding.assetKind
 * @param {string} finding.assetValue
 * @param {string} finding.sourceName
 * @param {string} [finding.sourceRef]
 * @param {string} [finding.matchKind]
 * @param {string} [finding.verdict]
 * @param {string} [finding.reason]
 * @param {string} finding.evidenceHint   Masked, safe to store/show
 * @param {string} [finding.evidence]     Raw matched text, encrypted here
 * @param {string} [finding.severity]
 * @param {string|Date} [finding.observedAt]
 * @returns {Promise<BreachFinding>}
 */
export async function createFinding(finding) {
    let cipher = null;
    if (finding.evidence) {
        if (canEncrypt()) {
            cipher = encrypt(finding.evidence);
        } else {
            // Without a key we refuse to store the secret in the clear; the
            // masked hint still records that something matched.
            logger.warn(
                { source: finding.sourceName },
                'No TOKEN_ENCRYPTION_KEY/API_KEY: storing breach finding without encrypted evidence'
            );
        }
    }

    const row = await queryOne(
        `INSERT INTO breach_findings
            (asset_id, asset_kind, asset_value, source_name, source_ref, match_kind,
             verdict, reason, evidence_cipher, evidence_hint, severity, observed_at)
         VALUES
            (@assetId, @assetKind, @assetValue, @sourceName, @sourceRef, @matchKind,
             @verdict, @reason, @cipher, @evidenceHint, @severity, @observedAt)
         RETURNING *`,
        {
            assetId: finding.assetId,
            assetKind: finding.assetKind,
            assetValue: finding.assetValue,
            sourceName: finding.sourceName,
            sourceRef: finding.sourceRef ?? null,
            matchKind: finding.matchKind ?? 'exact',
            verdict: finding.verdict ?? 'match',
            reason: finding.reason ?? null,
            cipher,
            evidenceHint: finding.evidenceHint ?? null,
            severity: finding.severity ?? 'UNKNOWN',
            observedAt: finding.observedAt ?? null,
        }
    );
    return toEntity(row);
}

/**
 * @param {{ assetId?: number, sourceName?: string, limit?: number }} [options]
 * @returns {Promise<BreachFinding[]>}
 */
export async function listFindings({ assetId = null, sourceName = null, limit = 200 } = {}) {
    const clauses = [];
    const params = { limit };
    if (assetId !== null) { clauses.push('asset_id = @assetId'); params.assetId = assetId; }
    if (sourceName !== null) { clauses.push('source_name = @sourceName'); params.sourceName = sourceName; }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await queryAll(
        `SELECT * FROM breach_findings ${where} ORDER BY created_at DESC LIMIT @limit`,
        params
    );
    return rows.map(toEntity);
}

/**
 * Coverage per source: how many findings each has produced and when it last
 * did, for the dashboard. Keyed by source name.
 * @returns {Promise<Map<string, { findings: number, lastObservedAt: string|null }>>}
 */
export async function findingCountsBySource() {
    const rows = await queryAll(
        `SELECT source_name, count(*)::int AS n, max(coalesce(observed_at, created_at)) AS last_at
           FROM breach_findings GROUP BY source_name`
    );
    return new Map(rows.map(row => [row.source_name, { findings: row.n, lastObservedAt: row.last_at }]));
}

/**
 * The decrypted evidence for one finding — the only path that returns a secret,
 * for a deliberate operator reveal. Returns null when there is nothing stored or
 * the key has changed (logged, not thrown, so a reveal degrades gracefully).
 * @param {number|string} id
 * @returns {Promise<string|null>}
 */
export async function revealEvidence(id) {
    const row = await queryOne('SELECT evidence_cipher FROM breach_findings WHERE id = @id', { id });
    if (!row?.evidence_cipher) return null;
    try {
        return decrypt(row.evidence_cipher);
    } catch (err) {
        logger.error({ err, findingId: id }, 'Failed to decrypt breach finding evidence');
        return null;
    }
}
