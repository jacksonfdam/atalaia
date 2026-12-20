import { query, queryAll, queryOne, withTransaction } from '../db/pool.js';
import { Status } from '../../domain/enums/Status.js';
import { checkInfo } from './checks/checkCatalog.js';
import { SEVERITY_RANK } from './checks/checkRegistry.js';

/**
 * Persistence and lifecycle for recon check findings.
 *
 * Each run hands `applyResults` what the checks found, one result per
 * (check, subject), and the store decides what that means for the findings:
 *
 *   fail    + no row                       insert OPEN                       -> opened
 *   fail    + OPEN / ACKNOWLEDGED          refresh the evidence, keep status -> refreshed
 *   fail    + RESOLVED by 'auto'           reopen, clear notified_at         -> reopened
 *   fail    + RESOLVED by 'operator'       leave resolved (accepted risk)
 *   pass    + OPEN / ACKNOWLEDGED          RESOLVED by 'auto'                -> resolved
 *   unknown / pass with no row             nothing; unknown is counted
 *
 * A failed lookup is `unknown`, so it never clears a finding. A refresh that
 * turns a never-notified `unverified` row into `confirmed` is returned in
 * `upgraded`, so the caller can alert on it then.
 */

const VISIBLE = `a.deleted_at IS NULL AND a.ownership = 'owned'`;
const WITH_ASSET = `SELECT c.*, a.value AS asset_value FROM recon_checks c JOIN monitored_assets a ON a.id = c.asset_id`;

function toCheck(row) {
    if (!row) return null;
    const info = checkInfo(row.check_id);
    return {
        id: Number(row.id),
        assetId: Number(row.asset_id),
        assetValue: row.asset_value,
        checkId: row.check_id,
        family: info?.family ?? row.check_id.split('.')[0],
        title: info?.title ?? row.check_id,
        remediation: info?.remediation ?? null,
        subject: row.subject,
        severity: row.severity,
        verdict: row.verdict,
        reason: row.reason,
        evidence: row.evidence ?? {},
        status: row.status,
        resolvedBy: row.resolved_by,
        firstObservedAt: row.first_observed_at,
        observedAt: row.observed_at,
        acknowledgedAt: row.acknowledged_at,
        resolvedAt: row.resolved_at,
        notifiedAt: row.notified_at,
        notifiedChannels: row.notified_channels,
    };
}

async function fetchOne(id, client) {
    return toCheck(await queryOne(`${WITH_ASSET} WHERE c.id = @id`, { id }, client));
}

/**
 * @param {{ assetId: number, results: Array<import('./checks/checkResult.js').CheckResult>, alertThreshold?: number }} input
 */
export async function applyResults({ assetId, results, alertThreshold = Infinity }) {
    return withTransaction(async client => {
        const outcome = { opened: [], reopened: [], upgraded: [], refreshed: 0, resolved: 0, unknown: 0 };

        for (const r of results) {
            if (r.state === 'unknown') {
                outcome.unknown += 1;
                continue;
            }
            const params = {
                assetId,
                checkId: r.checkId,
                subject: r.subject,
                severity: r.severity,
                verdict: r.verdict,
                reason: r.reason,
                evidence: JSON.stringify(r.evidence ?? {}),
            };
            const existing = await queryOne(
                'SELECT * FROM recon_checks WHERE asset_id = @assetId AND check_id = @checkId AND subject = @subject FOR UPDATE',
                params,
                client
            );

            if (r.state === 'pass') {
                if (existing && existing.status !== Status.RESOLVED) {
                    await query(
                        `UPDATE recon_checks SET status = 'RESOLVED', resolved_at = now(), resolved_by = 'auto' WHERE id = @id`,
                        { id: existing.id },
                        client
                    );
                    outcome.resolved += 1;
                }
                continue;
            }

            // state === 'fail'
            if (!existing) {
                const row = await queryOne(
                    `INSERT INTO recon_checks (asset_id, check_id, subject, severity, verdict, reason, evidence)
                     VALUES (@assetId, @checkId, @subject, @severity, @verdict, @reason, @evidence::jsonb)
                     RETURNING id`,
                    params,
                    client
                );
                outcome.opened.push(await fetchOne(row.id, client));
            } else if (existing.status === Status.RESOLVED) {
                if (existing.resolved_by === 'operator') continue;
                await query(
                    `UPDATE recon_checks
                        SET status = 'OPEN', resolved_at = NULL, resolved_by = NULL, acknowledged_at = NULL,
                            notified_at = NULL, notified_channels = NULL, observed_at = now(),
                            severity = @severity, verdict = @verdict, reason = @reason, evidence = @evidence::jsonb
                      WHERE id = @id`,
                    { ...params, id: existing.id },
                    client
                );
                outcome.reopened.push(await fetchOne(existing.id, client));
            } else {
                await query(
                    `UPDATE recon_checks
                        SET observed_at = now(), severity = @severity, verdict = @verdict, reason = @reason,
                            evidence = @evidence::jsonb
                      WHERE id = @id`,
                    { ...params, id: existing.id },
                    client
                );
                outcome.refreshed += 1;
                const lifted =
                    existing.verdict === 'unverified' ||
                    (SEVERITY_RANK[r.severity] ?? 0) > (SEVERITY_RANK[existing.severity] ?? 0);
                if (r.verdict === 'confirmed' && lifted && !existing.notified_at) {
                    outcome.upgraded.push(await fetchOne(existing.id, client));
                }
            }
        }

        const owe = [...outcome.opened, ...outcome.reopened, ...outcome.upgraded]
            .filter(c => c.verdict === 'confirmed' && (SEVERITY_RANK[c.severity] ?? 0) >= alertThreshold && !c.notifiedAt)
            .map(c => c.id);
        if (owe.length > 0) await query('UPDATE recon_checks SET alert_owed = true WHERE id = ANY(@ids::bigint[])', { ids: owe }, client);
        return outcome;
    });
}

/** Findings whose alert has not been attempted yet, oldest first. A resolved finding is not worth an alert any more. */
export async function owedAlerts() {
    const rows = await queryAll(
        `${WITH_ASSET} WHERE c.alert_owed AND c.status <> 'RESOLVED' AND ${VISIBLE} ORDER BY c.id`
    );
    return rows.map(toCheck);
}

/** Subjects that still have an OPEN or ACKNOWLEDGED finding of a family (they must be re-checked even if they left the inventory). */
export async function openSubjects(assetId, family) {
    const rows = await queryAll(
        `SELECT DISTINCT subject FROM recon_checks
          WHERE asset_id = @assetId AND check_id LIKE @prefix AND status IN ('OPEN', 'ACKNOWLEDGED')
          ORDER BY subject`,
        { assetId, prefix: `${family}.%` }
    );
    return rows.map(r => r.subject);
}

/**
 * @param {{ assetId?: number|null, status?: string|null, severity?: string|null, checkId?: string|null, limit?: number }} [options]
 */
export async function listChecks({ assetId = null, status = null, severity = null, checkId = null, limit = 200 } = {}) {
    const clauses = [VISIBLE];
    const params = { limit };
    if (assetId !== null) { clauses.push('c.asset_id = @assetId'); params.assetId = assetId; }
    if (status !== null) { clauses.push('c.status = @status'); params.status = status; }
    if (severity !== null) { clauses.push('c.severity = @severity'); params.severity = severity; }
    if (checkId !== null) { clauses.push('c.check_id = @checkId'); params.checkId = checkId; }
    const rows = await queryAll(
        `${WITH_ASSET} WHERE ${clauses.join(' AND ')} ORDER BY c.observed_at DESC, c.id DESC LIMIT @limit`,
        params
    );
    return rows.map(toCheck);
}

/** @param {number|string} id */
export async function getCheck(id) {
    return fetchOne(id);
}

/**
 * Move a finding's status, stamping the audit timestamp. Resolving by hand is
 * `resolvedBy: 'operator'` (the default), which keeps it resolved for good.
 * @param {number|string} id
 * @param {string} status
 * @param {{ resolvedBy?: 'auto'|'operator' }} [options]
 */
export async function setStatus(id, status, { resolvedBy = 'operator' } = {}) {
    const sets = ['status = @status'];
    if (status === Status.ACKNOWLEDGED) sets.push('acknowledged_at = now()');
    if (status === Status.RESOLVED) sets.push('resolved_at = now()', 'resolved_by = @resolvedBy');
    await query(`UPDATE recon_checks SET ${sets.join(', ')} WHERE id = @id`, { id, status, resolvedBy });
    return fetchOne(id);
}

/**
 * Record that an alert was attempted (the send-once guard) and which channels it reached.
 * @param {number|string} id
 * @param {Array<{ channel: string, ok: boolean }>|null} [channels]
 */
export async function markNotified(id, channels = null) {
    await query('UPDATE recon_checks SET notified_at = now(), notified_channels = @channels::jsonb, alert_owed = false WHERE id = @id', {
        id,
        channels: channels === null ? null : JSON.stringify(channels),
    });
}
