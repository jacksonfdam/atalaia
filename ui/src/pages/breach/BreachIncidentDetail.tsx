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
  parseTimestamp,
  relativeTime,
} from '../../components/ui';
import { AiRiskBadge, AssessmentPanel } from '../../components/AssessmentPanel';
import {
  AlertChip,
  DARKWEB_KINDS,
  Disclosure,
  PageHead,
  PanelTabs,
  StatusSteps,
  incidentKind,
} from '../../components/monitor';
import type { BreachIncident } from '../../types';
import { BreachTabs } from './BreachTabs';
import { DarkwebTabs } from '../darkweb/DarkwebTabs';

type TechTab = 'summary' | 'identifiers';

/**
 * One incident: what was exposed and which asset it names first, the
 * lifecycle actions beside the title, the technical detail in a side panel.
 *
 * The API enforces the order (OPEN → ACKNOWLEDGED → RESOLVED) and answers 409
 * on an illegal move, so the buttons only offer the legal next steps and a
 * stale click surfaces the API's own reason.
 *
 * Dark-web mentions and ransomware listings are incidents too, so this page
 * serves them, under the Dark Web tabs.
 */
export function BreachIncidentDetail({ onAuthLost }: { onAuthLost: () => void }) {
  const { id } = useParams<{ id: string }>();
  const detail = useApi<BreachIncident>(id ? `/breach-monitor/incidents/${id}` : null, onAuthLost);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [techTab, setTechTab] = useState<TechTab>('summary');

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
  const kind = incident ? incidentKind(incident.fingerprint) : null;
  const darkweb = kind !== null && kind in DARKWEB_KINDS;
  const tabs = darkweb ? <DarkwebTabs /> : <BreachTabs />;

  if (!incident) {
    return (
      <>
        {tabs}
        <Window title="INCIDENT.DAT" accent="var(--severity-critical)">
          <Body>
            {detail.error ? <Notice kind="error">{detail.error}</Notice> : <Loading what="incident" />}
            <Link to="/breach">← All incidents</Link>
          </Body>
        </Window>
      </>
    );
  }

  const canAck = incident.status === 'OPEN';
  const canResolve = incident.status === 'OPEN' || incident.status === 'ACKNOWLEDGED';
  const evidence = incident.evidence ?? {};

  return (
    <>
      <PageHead
        crumbs={
          darkweb ? (
            <>
              <Link to="/darkweb">Dark Web</Link> / {DARKWEB_KINDS[kind!]} #{incident.id}
            </>
          ) : (
            <>
              <Link to="/breach">Breach Monitor</Link> / Incidents / #{incident.id}
            </>
          )
        }
        title={incident.title}
        meta={
          <>
            <SeverityBadge severity={incident.severity} />
            <StatusBadge status={incident.status} />
            <AiRiskBadge assessment={incident.assessment} />
            <span className="badge">{incident.sourceName}</span>
            <span className="muted" style={{ fontSize: '0.7rem' }}>
              last seen {relativeTime(incident.lastSeenAt)}
            </span>
            <AlertChip notifiedAt={incident.notifiedAt} channels={incident.notifiedChannels} pending="Not alerted yet" />
          </>
        }
        actions={
          <>
            <Link className="crumb-back" to={darkweb ? '/darkweb' : '/breach'}>
              ← {darkweb ? 'All alerts' : 'All incidents'}
            </Link>
            <StatusSteps status={incident.status} />
            <div className="row">
              {canAck ? (
                <button disabled={busy} onClick={() => act('acknowledge')}>
                  Acknowledge
                </button>
              ) : null}
              {canResolve ? (
                <button className="primary" disabled={busy} onClick={() => act('resolve')}>
                  Resolve
                </button>
              ) : null}
              {!canResolve ? <span className="muted">Resolved — no further action.</span> : null}
            </div>
            {canResolve ? <span className="muted" style={{ fontSize: '0.66rem' }}>Only the valid next steps are offered.</span> : null}
          </>
        }
      />

      {tabs}

      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}

      <div className="split">
        <div className="stack">
          <Window title="EXPOSED_DATA.DAT" accent="var(--severity-critical)">
            <Body>
              <pre className="evidence">{evidence.evidenceHint ?? '—'}</pre>
              <p className="muted" style={{ fontSize: '0.68rem', margin: '0.3rem 0 0.6rem' }}>
                Masked by the API — only a hint is ever stored or shown.
              </p>
              <dl className="kv">
                <dt>Match kind</dt>
                <dd className="mono">{evidence.matchKind ?? '—'}</dd>
                <dt>Verdict</dt>
                <dd className="mono">{evidence.verdict ?? '—'}</dd>
                <dt>Reason</dt>
                <dd>{evidence.reason ?? '—'}</dd>
                <dt>Source reference</dt>
                <dd className="mono" style={{ wordBreak: 'break-all' }}>
                  {evidence.sourceRef ?? '—'}
                </dd>
              </dl>
            </Body>
          </Window>

          <Window title="AFFECTED_ASSET.DAT" accent="var(--lime)">
            <Body>
              {evidence.assetValue || incident.assetId ? (
                <div className="row">
                  {evidence.assetKind ? <span className="badge">{evidence.assetKind}</span> : null}
                  <span className="mono">{evidence.assetValue ?? `asset #${incident.assetId}`}</span>
                  <Link
                    className="button"
                    to={`/breach/assets${incident.assetId ? `?asset=${incident.assetId}` : ''}`}
                    style={{ marginLeft: 'auto' }}
                  >
                    View in Assets
                  </Link>
                </div>
              ) : (
                <p className="muted">Not linked to a monitored asset.</p>
              )}
            </Body>
          </Window>

          <Window title="TIMELINE.LOG" accent="var(--cyan)">
            <Body>
              <ol className="timeline">
                {timeline(incident).map(event => (
                  <li key={event.label}>
                    <time dateTime={event.at}>{formatDate(event.at)}</time>
                    <span>{event.label}</span>
                  </li>
                ))}
              </ol>
            </Body>
          </Window>

          <Disclosure
            summary="AI assessment"
            note={<AiRiskBadge assessment={incident.assessment} />}
          >
            <AssessmentPanel
              assessment={incident.assessment}
              regeneratePath={`/breach-monitor/incidents/${incident.id}/assessment`}
              onRegenerated={detail.reload}
            />
          </Disclosure>
        </div>

        <Window title="TECHNICAL_DETAILS.DAT" accent="var(--pink)">
          <Body>
            <PanelTabs
              label="Technical details"
              value={techTab}
              onChange={setTechTab}
              tabs={[
                { id: 'summary', label: 'Summary' },
                { id: 'identifiers', label: 'Identifiers' },
              ]}
            >
              {techTab === 'summary' ? (
                <dl className="kv compact">
                  <dt>Records</dt>
                  <dd>{incident.recordCount}</dd>
                  <dt>Source</dt>
                  <dd className="mono">{incident.sourceName}</dd>
                  <dt>First seen</dt>
                  <dd>{formatDate(incident.firstSeenAt)}</dd>
                  <dt>Last seen</dt>
                  <dd>{formatDate(incident.lastSeenAt)}</dd>
                  <dt>Status changed</dt>
                  <dd>
                    {incident.statusChangedAt
                      ? `${formatDate(incident.statusChangedAt)}${incident.statusChangedBy ? ` by ${incident.statusChangedBy}` : ''}`
                      : '—'}
                  </dd>
                  {incident.resolvedAt ? (
                    <>
                      <dt>Resolved</dt>
                      <dd>{formatDate(incident.resolvedAt)}</dd>
                    </>
                  ) : null}
                </dl>
              ) : (
                <dl className="kv compact">
                  <dt>Incident</dt>
                  <dd className="mono">#{incident.id}</dd>
                  <dt>Fingerprint</dt>
                  <dd className="mono" style={{ wordBreak: 'break-all' }}>
                    {incident.fingerprint}
                  </dd>
                  <dt>Asset id</dt>
                  <dd className="mono">{incident.assetId ?? '—'}</dd>
                  <dt>Source ref</dt>
                  <dd className="mono" style={{ wordBreak: 'break-all' }}>
                    {evidence.sourceRef ?? '—'}
                  </dd>
                </dl>
              )}
            </PanelTabs>
          </Body>
        </Window>
      </div>
    </>
  );
}

/** What the incident's own timestamps say happened, newest first. Nothing else is recorded. */
function timeline(incident: BreachIncident): { at: string; label: string }[] {
  const events: { at: string; label: string }[] = [
    { at: incident.firstSeenAt, label: 'First seen' },
    { at: incident.lastSeenAt, label: 'Last seen' },
  ];
  if (incident.notifiedAt) events.push({ at: incident.notifiedAt, label: 'Alert sent' });
  if (incident.statusChangedAt) {
    events.push({
      at: incident.statusChangedAt,
      label: `Status changed${incident.statusChangedBy ? ` by ${incident.statusChangedBy}` : ''}`,
    });
  }
  if (incident.resolvedAt && incident.resolvedAt !== incident.statusChangedAt) {
    events.push({ at: incident.resolvedAt, label: 'Resolved' });
  }
  return events.sort((a, b) => parseTimestamp(b.at).getTime() - parseTimestamp(a.at).getTime());
}
