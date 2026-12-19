import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { api } from '../../api/client';
import { Body, Loading, Notice, SeverityBadge, StatusBadge, Window, formatDate, relativeTime } from '../../components/ui';
import { AiRiskBadge, AssessmentPanel } from '../../components/AssessmentPanel';
import { AlertChip, DARKWEB_KINDS, PageHead, PanelTabs, incidentKind } from '../../components/monitor';
import type { BreachIncident, Investigation, ScopeAsset } from '../../types';
import { DarkwebTabs } from './DarkwebTabs';
import { CopyText, STATUS_TEXT } from './investigationShared';
import { PreviewPanel, useResultPreview } from './resultPreview';

type TechTab = 'source' | 'report';
type Action = 'acknowledge' | 'dismiss' | 'resolve';

const DONE: Record<Action, string> = {
  acknowledge: 'Acknowledged.',
  dismiss: 'Dismissed: resolved as not relevant.',
  resolve: 'Resolved.',
};

/**
 * One dark-web alert: a mention on an onion search engine or a ransomware
 * leak-site listing that names a monitored asset.
 *
 * It leads with the sanitized evidence, then which asset it correlates with,
 * then the investigation that found it when one did. Triage is the incident
 * lifecycle: acknowledge, resolve, or dismiss — resolved with the reason
 * "dismissed", so a false positive is told apart from a fixed exposure. The
 * API enforces the order and answers 409 on an illegal move.
 */
export function DarkwebAlertDetail({ onAuthLost }: { onAuthLost: () => void }) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const detail = useApi<BreachIncident>(id ? `/breach-monitor/incidents/${id}` : null, onAuthLost);
  const incident = detail.data;
  const investigationId = incident?.evidence?.investigationId ?? null;
  const investigation = useApi<Investigation>(investigationId ? `/darkweb/investigations/${investigationId}` : null, onAuthLost);
  const assets = useApi<{ assets: ScopeAsset[] }>(incident?.assetId ? '/search/assets' : null, onAuthLost);
  const { preview, toggle } = useResultPreview(investigationId ?? undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [techTab, setTechTab] = useState<TechTab>('source');

  async function act(action: Action) {
    if (!id) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.post(`/breach-monitor/incidents/${id}/${action}`);
      setMessage({ kind: 'ok', text: DONE[action] });
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      // Either way, show the status the API now holds.
      detail.reload();
      setBusy(false);
    }
  }

  // Running again repeats the investigation as it was asked; a follow-up query
  // starts a new one with the same focus.
  async function investigate(query?: string) {
    const run = investigation.data;
    if (!run) return;
    setBusy(true);
    try {
      const started = await api.post<{ id: number }>('/darkweb/investigations', {
        query: query ?? run.query,
        preset: run.preset,
        ...(!query && run.custom_instructions ? { customInstructions: run.custom_instructions } : {}),
      });
      navigate(`/darkweb/investigations/${started.id}`);
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
      setBusy(false);
    }
  }

  if (!incident) {
    return (
      <>
        <DarkwebTabs />
        <Window title="ALERT.DAT" accent="var(--severity-critical)">
          <Body>
            {detail.error ? <Notice kind="error">{detail.error}</Notice> : <Loading what="alert" />}
            <Link to="/darkweb">← All alerts</Link>
          </Body>
        </Window>
      </>
    );
  }

  const kind = incidentKind(incident.fingerprint) ?? '';
  const evidence = incident.evidence ?? {};
  const canAck = incident.status === 'OPEN';
  const canClose = incident.status === 'OPEN' || incident.status === 'ACKNOWLEDGED';
  const asset = assets.data?.assets.find(item => item.id === incident.assetId);
  const run = investigation.data;
  const result = run?.results.find(item => item.url === evidence.sourceRef);

  return (
    <>
      <PageHead
        crumbs={<Link className="crumb-back" to="/darkweb">← Alerts</Link>}
        title={incident.title}
        meta={
          <>
            <span className="badge" data-kind={kind}>
              {DARKWEB_KINDS[kind] ?? kind}
            </span>
            <SeverityBadge severity={incident.severity} />
            <AiRiskBadge assessment={incident.assessment} />
            {incident.resolution === 'dismissed' ? <span className="badge">dismissed</span> : <StatusBadge status={incident.status} />}
            <span className="muted" style={{ fontSize: '0.7rem' }}>
              seen {relativeTime(incident.lastSeenAt)}
            </span>
            <AlertChip notifiedAt={incident.notifiedAt} channels={incident.notifiedChannels} pending="Not alerted yet" />
          </>
        }
        actions={
          <div className="row">
            {canAck ? (
              <button disabled={busy} onClick={() => act('acknowledge')}>
                Acknowledge
              </button>
            ) : null}
            {canClose ? (
              <>
                <button disabled={busy} onClick={() => act('dismiss')} title="Resolve as not relevant: a false positive, or not ours">
                  Dismiss
                </button>
                <button className="primary" disabled={busy} onClick={() => act('resolve')}>
                  Resolve
                </button>
              </>
            ) : (
              <span className="muted">
                {incident.resolution === 'dismissed' ? 'Dismissed' : 'Resolved'} — no further action.
              </span>
            )}
          </div>
        }
      />

      <DarkwebTabs />

      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}

      <div className="split">
        <div className="stack">
          <Window title="EVIDENCE.DAT" accent={`var(--severity-${incident.severity.toLowerCase()})`} note={incident.severity}>
            <Body>
              <h3 className="window-heading">Evidence (sanitized)</h3>
              {result?.title ? <p style={{ margin: '0 0 0.4rem', fontWeight: 700 }}>{result.title}</p> : null}
              <pre className="evidence">{result?.snippet || evidence.evidenceHint || '—'}</pre>
              <p className="muted" style={{ fontSize: '0.68rem', margin: '0.3rem 0 0.6rem' }}>
                Masked by the search engine and by Atalaia.
              </p>
              {investigationId && evidence.sourceRef ? (
                <>
                  <div className="row">
                    <button type="button" onClick={() => toggle(evidence.sourceRef!)}>
                      {preview?.url === evidence.sourceRef ? 'Close preview' : 'Preview'}
                    </button>
                    <span className="muted" style={{ fontSize: '0.68rem' }}>
                      Read over Tor when you ask. Nothing is stored; sensitive data shows masked.
                    </span>
                  </div>
                  {preview?.url === evidence.sourceRef ? <PreviewPanel preview={preview} /> : null}
                </>
              ) : null}
            </Body>
          </Window>

          <Window title="ASSET_CORRELATION.DAT" accent="var(--lime)" note="MATCH">
            <Body>
              <h3 className="window-heading">Asset correlation</h3>
              {evidence.assetValue || incident.assetId ? (
                <div className="row">
                  <span className="mono">{evidence.assetValue ?? asset?.value ?? `asset #${incident.assetId}`}</span>
                  {evidence.assetKind ?? asset?.kind ? <span className="badge">{evidence.assetKind ?? asset?.kind}</span> : null}
                  {asset ? <span className="badge">{asset.ownership === 'third_party' ? 'third party' : 'owned'}</span> : null}
                  <Link to={`/breach/assets${incident.assetId ? `?asset=${incident.assetId}` : ''}`} style={{ marginLeft: 'auto' }}>
                    View in Assets
                  </Link>
                </div>
              ) : (
                <p className="muted">Not linked to a monitored asset.</p>
              )}
              {evidence.reason ? (
                <p className="muted" style={{ fontSize: '0.7rem', marginBottom: 0 }}>
                  {evidence.reason}
                </p>
              ) : null}
            </Body>
          </Window>

          {investigationId ? (
            <Window title="INVESTIGATION_CONTEXT.LOG" accent="var(--violet)" note="LOG">
              <Body>
                <h3 className="window-heading">Investigation context</h3>
                {investigation.error ? <Notice kind="error">{investigation.error}</Notice> : null}
                {!run && !investigation.error ? <Loading what="investigation" /> : null}
                {run ? (
                  <>
                    <dl className="kv">
                      <dt>Query</dt>
                      <dd className="mono">{run.query}</dd>
                      <dt>Preset</dt>
                      <dd>{run.preset}</dd>
                      <dt>Status</dt>
                      <dd>
                        {STATUS_TEXT[run.status]}
                        {run.engine_stats.length > 0
                          ? ` · ${run.engine_stats.filter(stat => stat.status !== 'failed').length} of ${run.engine_stats.length} engines answered`
                          : ''}
                        {` · started ${relativeTime(run.created_at)}`}
                        {run.finished_at ? `, finished ${relativeTime(run.finished_at)}` : ''}
                      </dd>
                    </dl>
                    <div className="row" style={{ marginTop: '0.6rem' }}>
                      <Link className="button" to={`/darkweb/investigations/${run.id}`}>
                        Open investigation #{run.id}
                      </Link>
                      <button type="button" disabled={busy} onClick={() => investigate()}>
                        Run again
                      </button>
                    </div>
                    {run.pivots.length > 0 ? (
                      <>
                        <p className="label-small" style={{ marginTop: '0.8rem' }}>
                          Suggested follow-up queries
                        </p>
                        <div className="row" style={{ flexWrap: 'wrap', gap: '0.4rem' }}>
                          {run.pivots.map(pivot => (
                            <button key={pivot} type="button" className="chip" disabled={busy} onClick={() => investigate(pivot)}>
                              {pivot}
                            </button>
                          ))}
                        </div>
                      </>
                    ) : null}
                  </>
                ) : null}
              </Body>
            </Window>
          ) : null}
        </div>

        <Window title="TECHNICAL_DETAILS.DAT" accent="var(--cyan)" note="META">
          <Body>
            <PanelTabs
              label="Technical details"
              value={techTab}
              onChange={setTechTab}
              tabs={[
                { id: 'source', label: 'Source' },
                { id: 'report', label: 'Report' },
              ]}
            >
              {techTab === 'source' ? (
                <>
                <p className="label-small">Address</p>
                <div className="evidence" style={{ marginBottom: '0.6rem' }}>
                  {evidence.sourceRef ? <CopyText text={evidence.sourceRef} /> : '—'}
                </div>
                <dl className="kv compact">
                  <dt>Source</dt>
                  <dd className="mono">{incident.sourceName}</dd>
                  {result ? (
                    <>
                      <dt>Search engine</dt>
                      <dd className="mono">{result.engine}</dd>
                      <dt>Host label</dt>
                      <dd>{result.hostLabel?.replace(/_/g, ' ') ?? '—'}</dd>
                      <dt>Page read by the model</dt>
                      <dd>{run?.selected.some(page => page.url === result.url) ? 'yes' : 'no'}</dd>
                    </>
                  ) : null}
                  <dt>First seen</dt>
                  <dd>{formatDate(incident.firstSeenAt)}</dd>
                  <dt>Last seen</dt>
                  <dd>{formatDate(incident.lastSeenAt)}</dd>
                  <dt>Fingerprint</dt>
                  <dd className="mono" style={{ wordBreak: 'break-all' }}>
                    {incident.fingerprint}
                  </dd>
                </dl>
                </>
              ) : (
                <>
                  <AssessmentPanel
                    assessment={incident.assessment}
                    regeneratePath={`/breach-monitor/incidents/${incident.id}/assessment`}
                    onRegenerated={detail.reload}
                  />
                  <p className="muted" style={{ fontSize: '0.66rem' }}>
                    Written by a model from untrusted pages; check the source before acting.
                  </p>
                </>
              )}
            </PanelTabs>
          </Body>
        </Window>
      </div>
    </>
  );
}
