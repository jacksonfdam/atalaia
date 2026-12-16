import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { api } from '../api/client';
import {
  Window,
  Body,
  Loading,
  Notice,
  Empty,
  SeverityBadge,
  StatusBadge,
  SEVERITY_COLOR,
  formatDate,
} from '../components/ui';
import type { VulnerabilityDetail } from '../types';

export function VulnDetail({ onAuthLost }: { onAuthLost: () => void }) {
  const { cveId } = useParams<{ cveId: string }>();
  const detail = useApi<VulnerabilityDetail>(cveId ? `/vulnerabilities/${cveId}` : null, onAuthLost);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);

  async function changeStatus(status: 'ACKNOWLEDGED' | 'RESOLVED') {
    if (!cveId) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.patch(`/vulnerabilities/${cveId}/status`, { status, changedBy: 'console' });
      setMessage(
        status === 'ACKNOWLEDGED'
          ? 'Acknowledged. Atalaia is generating a mitigation guide in the background if an LLM provider is configured.'
          : 'Resolved.'
      );
      detail.reload();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function explain() {
    if (!cveId) return;
    setExplaining(true);
    setExplainError(null);
    try {
      await api.post(`/vulnerabilities/${cveId}/explain`);
      detail.reload();
    } catch (err) {
      // The model's own reason, not a generic failure — a wrong endpoint and a
      // base model that answered nothing are different problems.
      setExplainError((err as Error).message);
    } finally {
      setExplaining(false);
    }
  }

  if (detail.loading) return <Loading what={cveId ?? 'vulnerability'} />;
  if (detail.error) return <Notice kind="error">{detail.error}</Notice>;
  if (!detail.data) return <Empty>Not found.</Empty>;

  const { vulnerability: vuln, timeline, affectedRepositories, owners } = detail.data;

  return (
    <>
      <Window
        title={`${vuln.cve_id}.CVE`}
        note={vuln.source}
        accent={SEVERITY_COLOR[vuln.severity] ?? 'var(--pink)'}
        actions={
          <span className="cell-actions">
            <button disabled={busy || vuln.status !== 'OPEN'} onClick={() => changeStatus('ACKNOWLEDGED')}>
              Ack
            </button>
            <button disabled={busy || vuln.status === 'RESOLVED'} onClick={() => changeStatus('RESOLVED')}>
              Resolve
            </button>
          </span>
        }
      >
        <Body>
          <div className="row" style={{ marginBottom: '0.6rem' }}>
            <SeverityBadge severity={vuln.severity} />
            <StatusBadge status={vuln.status} />
            {vuln.exploited ? <span className="badge exploited">Known exploited</span> : null}
            <span className="spacer" />
            <Link to="/vulnerabilities">← Back to list</Link>
          </div>

          {/* Sits under the panel's <h2> titlebar, so it is an <h3>; the inline
              type keeps the prominent size the detail title had as an <h1>. */}
          <h3
            style={{
              marginBottom: '0.5rem',
              fontSize: 'clamp(1.3rem, 2.2vw, 2rem)',
              fontWeight: 900,
              lineHeight: 0.95,
            }}
          >
            {vuln.title ?? vuln.cve_id}
          </h3>

          {message ? <Notice kind="ok">{message}</Notice> : null}

          <dl className="kv" style={{ marginTop: '0.6rem' }}>
            <dt>CVSS</dt>
            <dd className="mono">{vuln.cvss_score ?? 'Not scored by this source'}</dd>

            <dt>Technologies</dt>
            <dd>{vuln.affectedTechnologies.length ? vuln.affectedTechnologies.join(', ') : '—'}</dd>

            <dt>Source</dt>
            <dd>
              {vuln.source}
              {vuln.source_url ? (
                <>
                  {' · '}
                  <a href={vuln.source_url} target="_blank" rel="noreferrer noopener">
                    advisory ↗
                  </a>
                </>
              ) : null}
            </dd>

            <dt>Changed by</dt>
            <dd>{vuln.status_changed_by ?? '—'}</dd>
          </dl>
        </Body>
      </Window>

      <div className="grid cols-2">
        <Window title="DESCRIPTION.TXT" accent="var(--cyan)">
          <Body cool>
            <p className="prose">{vuln.description || 'No description supplied by the source.'}</p>
            {vuln.public_exploit_refs && vuln.public_exploit_refs.length > 0 ? (
              <>
                <h3 style={{ marginTop: '0.7rem' }}>Public exploit code</h3>
                <p className="muted" style={{ fontSize: '0.72rem' }}>
                  A published proof of concept, listed by deepdarkCTI. It lowers the bar to attack; it is
                  not evidence of exploitation in the wild.
                </p>
                <ul>
                  {vuln.public_exploit_refs.map(ref => (
                    <li key={ref.url}>
                      <a href={ref.url} target="_blank" rel="noreferrer noopener">
                        {ref.url}
                      </a>
                      {ref.type ? <span className="muted"> · {ref.type}</span> : null}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </Body>
        </Window>

        <Window
          title="EXPLANATION.AI"
          accent="var(--accent-primary)"
          actions={
            <button disabled={explaining} onClick={explain}>
              {explaining ? 'Writing…' : vuln.client_explanation ? 'Rewrite' : 'Explain'}
            </button>
          }
        >
          <Body cool>
            {explainError ? <Notice kind="error">{explainError}</Notice> : null}

            {vuln.client_explanation ? (
              <p className="prose">{vuln.client_explanation}</p>
            ) : (
              <Empty>
                No explanation yet. It is written when a CVE first arrives, so anything collected
                before a model was configured has none — <strong>Explain</strong> writes it now.
              </Empty>
            )}
          </Body>
        </Window>
      </div>

      <div className="grid cols-2">
        <Window title="TIMELINE.LOG" accent="var(--lime)">
          <Body>
            {timeline.length === 0 ? (
              <Empty>No events.</Empty>
            ) : (
              <ul className="timeline">
                {timeline.map((event, index) => (
                  <li key={`${event.event}-${index}`}>
                    <time className="mono">{formatDate(event.at)}</time>
                    <span>
                      <strong>{event.event}</strong>
                      {event.detail ? ` — ${event.detail}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Body>
        </Window>

        <Window title="BLAST_RADIUS.MAP" accent="var(--orange)">
          <Body>
            <h3>Affected repositories</h3>
            {affectedRepositories.length === 0 ? (
              <p className="muted">
                None matched. Correlation needs repositories scanned for dependencies.
              </p>
            ) : (
              <ul>
                {affectedRepositories.map(repo => (
                  <li key={repo.id}>{repo.name}</li>
                ))}
              </ul>
            )}

            <h3 style={{ marginTop: '0.7rem' }}>Owners</h3>
            {owners.length === 0 ? (
              <p className="muted">No owner assigned for this technology.</p>
            ) : (
              <ul>
                {owners.map(owner => (
                  <li key={owner.id}>
                    {owner.name} — {owner.email}
                  </li>
                ))}
              </ul>
            )}
          </Body>
        </Window>
      </div>
    </>
  );
}
