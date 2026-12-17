import { Fragment, useState } from 'react';
import { api } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import {
  Window,
  Body,
  Loading,
  Notice,
  Empty,
  SeverityBadge,
  StatusBadge,
  relativeTime,
  TableScroll,
} from '../../components/ui';
import { ReconTabs } from './ReconTabs';
import type { DorkFindingView } from './types';
import { AiRiskBadge, AssessmentPanel } from '../../components/AssessmentPanel';

const FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'OPEN', label: 'Open' },
  { value: 'ACKNOWLEDGED', label: 'Acknowledged' },
  { value: 'RESOLVED', label: 'Resolved' },
];

/**
 * Exposures the active recon scan has found, filterable by status, plus the
 * button that queues a scan. Each row shows the masked evidence hint only; the
 * raw snippet is revealed through a separate deliberate call, not listed here.
 */
export function ReconFindings({ onAuthLost }: { onAuthLost: () => void }) {
  const [status, setStatus] = useState('');
  const path = status ? `/recon-monitor/findings?status=${status}` : '/recon-monitor/findings';
  const list = useApi<{ findings: DorkFindingView[] }>(path, onAuthLost);
  const [busy, setBusy] = useState<number | 'scan' | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function act(id: number, verb: 'acknowledge' | 'resolve') {
    setBusy(id);
    setMessage(null);
    try {
      await api.post(`/recon-monitor/findings/${id}/${verb}`);
      setMessage({ kind: 'ok', text: `Finding ${id} ${verb}d` });
      list.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function scan() {
    setBusy('scan');
    setMessage(null);
    try {
      const res = await api.post<{ accepted: boolean }>('/recon-monitor/scan');
      setMessage({
        kind: 'ok',
        text: res.accepted ? 'Recon scan queued.' : 'A recon scan is already running.',
      });
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <ReconTabs />

      <Window
        title="RECON_FINDINGS.LOG"
        note={list.data ? `${list.data.findings.length} shown` : undefined}
        accent="var(--severity-high)"
        actions={
          <div className="row" style={{ gap: '0.4rem' }}>
            <select value={status} onChange={e => setStatus(e.target.value)}>
              {FILTERS.map(f => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
            <button className="primary" disabled={busy === 'scan'} onClick={scan}>
              Run scan
            </button>
          </div>
        }
      >
        <Body flush>
          {message ? (
            <Body>
              <Notice kind={message.kind}>{message.text}</Notice>
            </Body>
          ) : null}
          {list.loading && !list.data ? (
            <Body>
              <Loading what="findings" />
            </Body>
          ) : null}
          {list.error ? (
            <Body>
              <Notice kind="error">{list.error}</Notice>
            </Body>
          ) : null}

          {list.data && list.data.findings.length === 0 ? (
            <Body>
              <Empty>No findings{status ? ` with status ${status}` : ''}.</Empty>
            </Body>
          ) : null}

          {list.data && list.data.findings.length > 0 ? (
            <TableScroll label="Findings">
              <table>
                <thead>
                  <tr>
                    <th>URL</th>
                    <th>Asset</th>
                    <th>Category</th>
                    <th>Severity</th>
                    <th>AI risk</th>
                    <th>Verdict</th>
                    <th>Status</th>
                    <th>Seen</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.findings.map(finding => (
                    <Fragment key={finding.id}>
                    <tr>
                      <td>
                        <a href={finding.url} target="_blank" rel="noreferrer noopener">
                          {finding.url}
                        </a>
                        {finding.evidenceHint ? (
                          <div className="muted mono" style={{ fontSize: '0.62rem' }}>
                            {finding.evidenceHint}
                          </div>
                        ) : null}
                      </td>
                      <td className="tight mono">{finding.assetValue}</td>
                      <td className="tight mono">{finding.category}</td>
                      <td className="tight">
                        <SeverityBadge severity={finding.severity} />
                      </td>
                      <td className="tight">
                        <AiRiskBadge assessment={finding.assessment} />
                      </td>
                      <td className="tight mono">{finding.verdict}</td>
                      <td className="tight">
                        <StatusBadge status={finding.status} />
                      </td>
                      <td className="tight">{relativeTime(finding.observedAt)}</td>
                      <td className="tight">
                        <button onClick={() => setOpen(open === finding.id ? null : finding.id)}>
                          {open === finding.id ? 'Hide' : 'Details'}
                        </button>
                        {finding.status === 'OPEN' ? (
                          <button disabled={busy === finding.id} onClick={() => act(finding.id, 'acknowledge')}>
                            Ack
                          </button>
                        ) : null}
                        {finding.status !== 'RESOLVED' ? (
                          <button disabled={busy === finding.id} onClick={() => act(finding.id, 'resolve')}>
                            Resolve
                          </button>
                        ) : null}
                      </td>
                    </tr>
                    {open === finding.id ? (
                      <tr>
                        <td colSpan={9}>
                          {finding.remediation ? (
                            <p>
                              <strong>How to fix:</strong> {finding.remediation}
                            </p>
                          ) : null}
                          <AssessmentPanel
                            assessment={finding.assessment}
                            regeneratePath={`/recon-monitor/findings/${finding.id}/assessment`}
                            onRegenerated={list.reload}
                          />
                        </td>
                      </tr>
                    ) : null}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          ) : null}
        </Body>
      </Window>
    </>
  );
}
