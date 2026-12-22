import { useState } from 'react';
import { api } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import { useAssetScope } from '../../hooks/assetScope';
import {
  Window,
  Body,
  Loading,
  Notice,
  Empty,
  SeverityBadge,
  StatusBadge,
  SEVERITY_COLOR,
  relativeTime,
  TableScroll,
} from '../../components/ui';
import { severityRank } from '../../components/monitor';
import type { BreachScanState } from '../../types';
import { ReconHead, ReconTabs } from './ReconTabs';
import type { ChecksPayload, ReconCheckView } from './types';

/**
 * The Recon Monitor's checks: takeover and mail-security findings on the owned
 * domains, worst first. Each row says what is wrong, on which name, the
 * evidence and how to fix it. A finding clears itself when a later run proves
 * the problem gone, so "Needs action" is the default view.
 *
 * Above them, one coverage line per domain says what the last run could and
 * could not look at, so an unchecked name never reads as a clean one.
 */
export function ReconChecks({ onAuthLost }: { onAuthLost: () => void }) {
  const [needsAction, setNeedsAction] = useState(true);
  const [assetId] = useAssetScope();
  const params = new URLSearchParams();
  if (needsAction) params.set('status', 'OPEN');
  if (assetId !== null) params.set('assetId', String(assetId));
  const list = useApi<ChecksPayload>(`/recon-monitor/checks${params.size ? `?${params}` : ''}`, onAuthLost);
  const [busy, setBusy] = useState<number | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function act(id: number, verb: 'acknowledge' | 'resolve') {
    setBusy(id);
    setMessage(null);
    try {
      await api.post(`/recon-monitor/checks/${id}/${verb}`);
      setMessage({ kind: 'ok', text: `Check ${id} ${verb}d.` });
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
      list.reload();
    }
  }

  const checks = [...(list.data?.checks ?? [])].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity) || a.subject.localeCompare(b.subject)
  );
  const groups = groupBySeverity(checks);
  const enabled = list.data?.enabled === true;
  const coverage = Object.entries(list.data?.coverage ?? {});

  return (
    <>
      <ReconHead
        onAuthLost={onAuthLost}
        actions={<RunChecksButton enabled={enabled} onAuthLost={onAuthLost} onStarted={() => list.reload()} />}
      />
      <ReconTabs />

      {list.data && !enabled ? (
        <Notice kind="warn">
          Checks are off. Turn them on under Settings, or set <span className="mono">RECON_CHECKS_ENABLED=true</span>, to look
          for subdomain takeovers and SPF, DMARC and DKIM gaps on your owned domains.
        </Notice>
      ) : null}

      <div className="toolbar" role="group" aria-label="Filter" style={{ marginBottom: 0 }}>
        <button className={needsAction ? 'primary' : ''} aria-pressed={needsAction} onClick={() => setNeedsAction(true)}>
          Needs action
        </button>
        <button className={!needsAction ? 'primary' : ''} aria-pressed={!needsAction} onClick={() => setNeedsAction(false)}>
          All
        </button>
      </div>

      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {list.error ? <Notice kind="error">{list.error}</Notice> : null}
      {list.loading && !list.data ? <Loading what="checks" /> : null}

      {coverage.length > 0 ? (
        <Window title="COVERAGE.LOG" note={list.data?.lastRun ? `last run ${relativeTime(list.data.lastRun.finishedAt)}` : undefined}>
          <Body>
            <ul className="plain-list">
              {coverage.map(([domain, entry]) => (
                <li key={domain}>
                  <span className="mono">{domain}</span> <span className="muted">{coverageLine(entry)}</span>
                </li>
              ))}
            </ul>
          </Body>
        </Window>
      ) : null}

      {list.data && groups.length === 0 ? (
        <Window title="RECON_CHECKS.LOG" accent="var(--green)">
          <Body>
            <Empty>
              {!enabled
                ? 'No checks have run.'
                : list.data.lastRun === null
                  ? 'No run yet. Press Run checks.'
                  : needsAction
                    ? 'Nothing open. What the last run could look at came back clean, or was handled; see the coverage above for what it could not.'
                    : 'No findings.'}
            </Empty>
          </Body>
        </Window>
      ) : null}

      {groups.map(group => (
        <Window
          key={group.severity}
          title={`${group.severity} · ${group.checks.length}`}
          accent={SEVERITY_COLOR[group.severity] ?? 'var(--severity-unknown)'}
        >
          <Body flush>
            <TableScroll label={`${group.severity} checks`}>
              <table>
                <tbody>
                  {group.checks.map(check => (
                    <tr key={check.id}>
                      <td>
                        <div className="mono">{check.subject}</div>
                        <div>{check.title}</div>
                        <div className="muted" style={{ fontSize: '0.62rem' }}>
                          {check.assetValue} · {evidenceText(check)} · first seen {relativeTime(check.firstObservedAt)}
                        </div>
                        {check.verdict === 'unverified' ? (
                          <div className="muted" style={{ fontSize: '0.62rem' }}>
                            Unverified{check.reason ? `: ${check.reason}` : ''}
                          </div>
                        ) : null}
                        {check.remediation ? (
                          <details>
                            <summary>How to fix</summary>
                            <p style={{ margin: '0.3rem 0 0' }}>{check.remediation}</p>
                          </details>
                        ) : null}
                      </td>
                      <td className="tight">
                        <SeverityBadge severity={check.severity} />
                      </td>
                      <td className="tight">
                        <StatusBadge status={check.status} />
                      </td>
                      <td className="tight cell-actions">
                        {check.status === 'OPEN' ? (
                          <button disabled={busy === check.id} onClick={() => act(check.id, 'acknowledge')}>
                            Acknowledge
                          </button>
                        ) : null}
                        {check.status !== 'RESOLVED' ? (
                          <button disabled={busy === check.id} onClick={() => act(check.id, 'resolve')}>
                            Resolve
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </Body>
        </Window>
      ))}
    </>
  );
}

function RunChecksButton({
  enabled,
  onAuthLost,
  onStarted,
}: {
  enabled: boolean;
  onAuthLost: () => void;
  onStarted: () => void;
}) {
  const scan = useApi<BreachScanState>('/recon-monitor/checks/scan', onAuthLost);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function run() {
    setBusy(true);
    setMessage(null);
    try {
      await api.post('/recon-monitor/checks/scan');
      setMessage({ kind: 'ok', text: 'Checks queued. They run in the background.' });
      scan.reload();
      onStarted();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const state = scan.data;
  return (
    <>
      <button className="primary" disabled={busy || !enabled || state?.running} onClick={run}>
        {state?.running ? 'Checking…' : 'Run checks'}
      </button>
      <span className="muted mono" style={{ fontSize: '0.64rem' }}>
        {state?.running
          ? `started ${relativeTime(state.startedAt)}`
          : state?.lastRun
            ? `last run ${relativeTime(state.lastRun.finishedAt)}${state.lastRun.ok ? '' : ' (failed)'}`
            : 'not run yet'}
      </span>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
    </>
  );
}

function groupBySeverity(checks: ReconCheckView[]): Array<{ severity: string; checks: ReconCheckView[] }> {
  const groups = new Map<string, ReconCheckView[]>();
  for (const check of checks) groups.set(check.severity, [...(groups.get(check.severity) ?? []), check]);
  return [...groups.entries()].map(([severity, items]) => ({ severity, checks: items }));
}

/** What the last run could and could not look at for one domain, in words. */
function coverageLine(entry: ChecksPayload['coverage'][string]): string {
  const parts: string[] = [];
  if (entry.takeover === 'error') parts.push('takeover check failed');
  else if (entry.takeover === 'no subdomain inventory') parts.push('no subdomain inventory, so no takeover check (run the attack surface collection first)');
  else parts.push(`checked ${entry.hosts} host${entry.hosts === 1 ? '' : 's'}`);
  if (entry.needsProbe > 0) {
    parts.push(`${entry.needsProbe} need the HTTP probe to be verified (RECON_TAKEOVER_HTTP_PROBE)`);
  }
  if (entry.mail === 'error') parts.push('mail check failed');
  if (entry.unknown > 0) parts.push(`${entry.unknown} lookup${entry.unknown === 1 ? '' : 's'} could not be completed`);
  return parts.join('; ');
}

/** The evidence of a check as one short line: its chain as a path, the rest as key=value. */
function evidenceText(check: ReconCheckView): string {
  const entries = Object.entries(check.evidence ?? {});
  if (entries.length === 0) return 'no evidence recorded';
  return entries
    .map(([key, value]) => (key === 'chain' && Array.isArray(value) ? value.join(' → ') : `${key}=${Array.isArray(value) ? value.join(' → ') : String(value)}`))
    .join(', ');
}
