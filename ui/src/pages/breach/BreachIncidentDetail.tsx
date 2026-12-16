import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { api } from '../../api/client';
import {
  Window,
  Body,
  Loading,
  Notice,
  SeverityBadge,
  StatusBadge,
  formatDate,
  relativeTime,
} from '../../components/ui';
import type { BreachIncident } from '../../types';
import { BreachTabs } from './BreachTabs';
import { AssessmentPanel } from '../../components/AssessmentPanel';

/**
 * One incident, with the lifecycle actions. The API enforces the order
 * (OPEN → ACKNOWLEDGED → RESOLVED) and answers 409 on an illegal move, so the
 * buttons only offer the legal next steps and a stale click surfaces the API's
 * own reason.
 */
export function BreachIncidentDetail({ onAuthLost }: { onAuthLost: () => void }) {
  const { id } = useParams<{ id: string }>();
  const detail = useApi<BreachIncident>(id ? `/breach-monitor/incidents/${id}` : null, onAuthLost);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function act(action: 'acknowledge' | 'resolve') {
    if (!id) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.post(`/breach-monitor/incidents/${id}/${action}`);
      setMessage({ kind: 'ok', text: action === 'acknowledge' ? 'Acknowledged.' : 'Resolved.' });
      detail.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
      // A 409 means the view was stale — reload to show the real status.
      detail.reload();
    } finally {
      setBusy(false);
    }
  }

  const incident = detail.data;
  const canAck = incident?.status === 'OPEN';
  const canResolve = incident?.status === 'OPEN' || incident?.status === 'ACKNOWLEDGED';

  return (
    <>
      <BreachTabs />

      <p style={{ margin: '0 0 0.5rem' }}>
        <Link to="/breach/incidents">← All incidents</Link>
      </p>

      <Window
        title="INCIDENT.DAT"
        note={incident ? `#${incident.id}` : undefined}
        accent="var(--severity-critical)"
        actions={
          incident ? (
            <div className="row" style={{ gap: '0.3rem' }}>
              <button disabled={busy || !canAck} onClick={() => act('acknowledge')}>
                Acknowledge
              </button>
              <button
                className="primary"
                disabled={busy || !canResolve}
                onClick={() => act('resolve')}
              >
                Resolve
              </button>
            </div>
          ) : undefined
        }
      >
        <Body>
          {detail.loading && !incident ? <Loading what="incident" /> : null}
          {detail.error ? <Notice kind="error">{detail.error}</Notice> : null}
          {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}

          {incident ? (
            <>
              <h3 style={{ margin: '0.2rem 0 0.6rem', fontSize: '1rem' }}>{incident.title}</h3>

              <div className="row" style={{ gap: '0.6rem', marginBottom: '0.6rem' }}>
                <SeverityBadge severity={incident.severity} />
                <StatusBadge status={incident.status} />
                <span className="mono" style={{ fontSize: '0.72rem' }}>
                  {incident.sourceName}
                </span>
                {incident.status === 'RESOLVED' ? (
                  <span className="muted">resolved — no further action</span>
                ) : null}
              </div>

              <dl className="kv">
                <dt>Records</dt>
                <dd>{incident.recordCount}</dd>
                <dt>Fingerprint</dt>
                <dd className="mono" style={{ wordBreak: 'break-all' }}>{incident.fingerprint}</dd>
                <dt>Asset</dt>
                <dd>{incident.assetId ?? '—'}</dd>
                <dt>First seen</dt>
                <dd>{formatDate(incident.firstSeenAt)}</dd>
                <dt>Last seen</dt>
                <dd>
                  {formatDate(incident.lastSeenAt)} <span className="muted">({relativeTime(incident.lastSeenAt)})</span>
                </dd>
                <dt>Status changed</dt>
                <dd>
                  {incident.statusChangedAt ? (
                    <>
                      {formatDate(incident.statusChangedAt)}
                      {incident.statusChangedBy ? ` by ${incident.statusChangedBy}` : ''}
                    </>
                  ) : (
                    '—'
                  )}
                </dd>
                {incident.resolvedAt ? (
                  <>
                    <dt>Resolved</dt>
                    <dd>{formatDate(incident.resolvedAt)}</dd>
                  </>
                ) : null}
              </dl>

              <h3 style={{ margin: '0.8rem 0 0.3rem', fontSize: '0.8rem' }}>Evidence</h3>
              <p className="muted" style={{ fontSize: '0.68rem', marginBottom: '0.3rem' }}>
                Masked by the API — only a hint is ever stored or shown.
              </p>
              <pre className="mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: '0.72rem' }}>
                {incident.evidence?.evidenceHint ?? '—'}
              </pre>

              <AssessmentPanel
                assessment={incident.assessment}
                regeneratePath={`/breach-monitor/incidents/${incident.id}/assessment`}
              />
            </>
          ) : null}
        </Body>
      </Window>
    </>
  );
}
