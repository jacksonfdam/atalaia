import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { api } from '../../api/client';
import {
  Window,
  Body,
  Stat,
  Loading,
  Notice,
  Empty,
  SeverityBadge,
  StatusBadge,
  relativeTime,
  TableScroll,
} from '../../components/ui';
import { AiRiskBadge } from '../../components/AssessmentPanel';
import { Disclosure, PageHead } from '../../components/monitor';
import type { BreachIncident, BreachOverviewPayload, IncidentStatus } from '../../types';
import { BreachTabs } from './BreachTabs';

const FILTERS: { value: '' | IncidentStatus; label: string }[] = [
  { value: 'OPEN', label: 'Open' },
  { value: 'ACKNOWLEDGED', label: 'Acknowledged' },
  { value: 'RESOLVED', label: 'Resolved' },
  { value: '', label: 'All' },
];

/** The incidents API returns the latest 200; past that the list says so. */
const LIST_LIMIT = 200;

/**
 * The Breach Monitor's landing page: what needs action first. The counters and
 * the collection state come from the overview, the rows from the incidents
 * list, filtered by status in the API. Open is the default view; the rest is
 * one switch away.
 *
 * Vendor collection is detached, so "Collect now" only starts the job and the
 * page reports progress on the next load.
 */
export function BreachIncidents({ onAuthLost }: { onAuthLost: () => void }) {
  const overview = useApi<BreachOverviewPayload>('/breach-monitor/overview', onAuthLost);
  const [status, setStatus] = useState<'' | IncidentStatus>('OPEN');
  const path = status ? `/breach-monitor/incidents?status=${status}` : '/breach-monitor/incidents';
  const list = useApi<{ incidents: BreachIncident[] }>(path, onAuthLost);
  const [triggering, setTriggering] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function collect() {
    setTriggering(true);
    setMessage(null);
    try {
      await api.post('/breach-monitor/scan');
      setMessage({ kind: 'ok', text: 'Vendor collection started. It runs in the background — refresh in a minute.' });
      overview.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setTriggering(false);
    }
  }

  const data = overview.data;
  const counts = data?.incidents.byStatus ?? {};
  const scan = data?.scan;
  const rows = list.data?.incidents ?? [];
  const handled = (counts.ACKNOWLEDGED ?? 0) + (counts.RESOLVED ?? 0);

  return (
    <>
      <PageHead
        title="Breach Monitor"
        subtitle="Leaked credentials and data that name your monitored assets."
        meta={
          <span className="muted" style={{ fontSize: '0.7rem' }}>
            Each new incident alerts Slack, Teams, Discord and Telegram once.
          </span>
        }
        actions={
          <>
            <button className="primary" onClick={collect} disabled={triggering || scan?.running}>
              {triggering ? 'Starting…' : scan?.running ? 'Collecting…' : 'Collect now'}
            </button>
            <span className="muted mono" style={{ fontSize: '0.64rem' }}>
              {scan?.running
                ? 'collecting…'
                : scan?.lastRun
                  ? `last collection ${relativeTime(scan.lastRun.finishedAt)}`
                  : 'not collected yet'}
            </span>
          </>
        }
      />

      <BreachTabs />

      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {overview.error ? <Notice kind="error">{overview.error}</Notice> : null}
      {scan?.lastRun && !scan.lastRun.ok && scan.lastRun.error ? (
        <Notice kind="error">Last collection failed: {scan.lastRun.error}</Notice>
      ) : null}

      <Window title="BREACH_SUMMARY.DAT" accent="var(--pink)">
        <Body>
          {overview.loading && !data ? <Loading what="breach monitor" /> : null}
          {data ? (
            <div className="grid cols-4">
              <Stat label="Open" value={counts.OPEN ?? 0} />
              <Stat label="Incidents" value={data.incidents.total} />
              <Stat label="Assets watched" value={data.assets.enabled} />
              <Stat label="Assets total" value={data.assets.total} />
            </div>
          ) : null}
        </Body>
      </Window>

      <Window
        title="INCIDENTS.LOG"
        note={list.data ? `${rows.length}${rows.length >= LIST_LIMIT ? '+' : ''} shown` : undefined}
        accent="var(--cyan)"
      >
        <Body>
          <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>
            {status === 'OPEN' ? 'Needs action now' : status ? `${status.toLowerCase()} incidents` : 'All incidents'}
          </h3>
          <div className="toolbar" role="group" aria-label="Filter by status">
            {FILTERS.map(f => (
              <button
                key={f.value}
                className={status === f.value ? 'primary' : ''}
                aria-pressed={status === f.value}
                onClick={() => setStatus(f.value)}
              >
                {f.label}
                {f.value && counts[f.value] !== undefined ? ` (${counts[f.value]})` : ''}
              </button>
            ))}
          </div>
          {list.loading && !list.data ? <Loading what="incidents" /> : null}
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.data && rows.length === 0 ? (
            <Empty>
              {status === 'OPEN'
                ? 'Nothing open. Add assets, then import a dump or collect from a vendor to find more.'
                : `No incidents${status ? ` with status ${status}` : ''}.`}
            </Empty>
          ) : null}
        </Body>

        {rows.length > 0 ? (
          <Body flush>
            <IncidentTable incidents={rows} />
          </Body>
        ) : null}

        {status === 'OPEN' && handled > 0 ? (
          <Body>
            <button className="link" onClick={() => setStatus('')}>
              Acknowledged and resolved ({handled}) →
            </button>
          </Body>
        ) : null}
        {rows.length >= LIST_LIMIT ? (
          <Body>
            <p className="muted">Showing the {LIST_LIMIT} most recently seen.</p>
          </Body>
        ) : null}
      </Window>

      {data ? (
        <Disclosure summary="Source coverage" count={data.sources.length} note="which sources found what">
          <TableScroll label="Breach sources">
            <table>
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Tier</th>
                  <th>State</th>
                  <th>Key</th>
                  <th>Findings</th>
                  <th>Last seen</th>
                </tr>
              </thead>
              <tbody>
                {data.sources.map(source => (
                  <tr key={source.name}>
                    <td>
                      <Link to="/breach/sources">{source.label}</Link>
                      {source.unconfiguredReason ? <div className="muted">{source.unconfiguredReason}</div> : null}
                    </td>
                    <td className="tight mono">{source.tier}</td>
                    <td className="tight">{source.enabled ? 'enabled' : 'disabled'}</td>
                    <td className="tight">
                      {source.hasKey ? (
                        <span className="mono">{source.keyHint ?? 'configured'}</span>
                      ) : (source.requiresKey ?? source.kind === 'vendor') ? (
                        <span className="muted">not set</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="tight">{source.findings ?? 0}</td>
                    <td className="tight">{relativeTime(source.lastObservedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </Disclosure>
      ) : null}
    </>
  );
}

function IncidentTable({ incidents }: { incidents: BreachIncident[] }) {
  return (
    <TableScroll label="Incidents">
      <table>
        <thead>
          <tr>
            <th>Incident</th>
            <th>Severity</th>
            <th>AI risk</th>
            <th>Status</th>
            <th>Source</th>
            <th>Records</th>
            <th>Last seen</th>
            <th>Alert</th>
            <th>
              <span className="visually-hidden">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {incidents.map(incident => (
            <tr key={incident.id}>
              <td>
                <Link to={`/breach/incidents/${incident.id}`}>{incident.title}</Link>
                {incident.evidence?.evidenceHint ? (
                  <div className="muted mono" style={{ fontSize: '0.62rem' }}>
                    {incident.evidence.evidenceHint}
                  </div>
                ) : null}
              </td>
              <td className="tight">
                <SeverityBadge severity={incident.severity} />
              </td>
              <td className="tight">
                <AiRiskBadge assessment={incident.assessment} />
              </td>
              <td className="tight">
                <StatusBadge status={incident.status} />
              </td>
              <td className="tight mono">{incident.sourceName}</td>
              <td className="tight">{incident.recordCount}</td>
              <td className="tight">{relativeTime(incident.lastSeenAt)}</td>
              <td className="tight" title={incident.notifiedAt ? 'Sent to the alert channels' : 'Not sent yet'}>
                {incident.notifiedAt ? `sent ${relativeTime(incident.notifiedAt)}` : <span className="muted">—</span>}
              </td>
              <td className="tight">
                <Link className="button" to={`/breach/incidents/${incident.id}`}>
                  Open ›
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}
