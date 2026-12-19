import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { useAssetScope } from '../../hooks/assetScope';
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
import { Disclosure, PageHead, SEVERITY_ORDER } from '../../components/monitor';
import type { BreachIncident, BreachOverviewPayload, IncidentStatus } from '../../types';
import { BreachTabs } from './BreachTabs';

const FILTERS: { value: '' | IncidentStatus; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'OPEN', label: 'Open' },
  { value: 'ACKNOWLEDGED', label: 'Acknowledged' },
  { value: 'RESOLVED', label: 'Resolved' },
];

const SEVERITY_FILTERS = SEVERITY_ORDER.filter(severity => severity !== 'UNKNOWN');

/** One request holds every leak the page can show; past this the list says so. */
const LIST_LIMIT = 500;

/**
 * The Breach Monitor's landing page: what needs action first. Dark-web
 * mentions and ransomware listings are incidents too, but they are triaged on
 * the Dark Web page, so this list asks for leaks only (`kind=other`).
 *
 * The list is fetched once, worst first (severity, then status), and every
 * filter and counter on the page is computed from those same rows, so a chip's
 * count can never disagree with what clicking it shows. The asset chosen in the
 * top bar scopes it.
 *
 * Vendor collection is detached, so "Collect now" only starts the job and the
 * page reports progress on the next load.
 */
export function BreachIncidents({ onAuthLost }: { onAuthLost: () => void }) {
  const overview = useApi<BreachOverviewPayload>('/breach-monitor/overview', onAuthLost);
  const [assetId] = useAssetScope();
  const [status, setStatus] = useState<'' | IncidentStatus>('OPEN');
  const [severity, setSeverity] = useState('');
  const [source, setSource] = useState('');
  const path = `/breach-monitor/incidents?kind=other&sort=severity&limit=${LIST_LIMIT}${assetId !== null ? `&assetId=${assetId}` : ''}`;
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
  const scan = data?.scan;
  const all = useMemo(() => list.data?.incidents ?? [], [list.data]);
  const sources = useMemo(() => [...new Set(all.map(incident => incident.sourceName))].sort(), [all]);
  const matches = (incident: BreachIncident) =>
    (!severity || incident.severity === severity) && (!source || incident.sourceName === source);
  const filtered = all.filter(matches);
  const counts: Record<string, number> = {};
  for (const incident of filtered) counts[incident.status] = (counts[incident.status] ?? 0) + 1;
  const rows = filtered.filter(incident => !status || incident.status === status);
  // While looking at what is open, the rest folds away below rather than hiding behind a filter.
  const handled = status === 'OPEN' ? filtered.filter(incident => incident.status !== 'OPEN') : [];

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
              <Stat label="Open" value={list.data ? all.filter(incident => incident.status === 'OPEN').length : '…'} />
              <Stat label="Incidents" value={list.data ? `${all.length}${all.length >= LIST_LIMIT ? '+' : ''}` : '…'} />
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
          <div className="toolbar filter-bar">
            <div className="row" role="group" aria-label="Filter by status">
              {FILTERS.map(f => (
                <button
                  key={f.value}
                  className={status === f.value ? 'primary' : ''}
                  aria-pressed={status === f.value}
                  onClick={() => setStatus(f.value)}
                >
                  {f.label}
                  {f.value ? ` (${counts[f.value] ?? 0})` : ` (${filtered.length})`}
                </button>
              ))}
            </div>
            <div className="row" role="group" aria-label="Filter by severity">
              {SEVERITY_FILTERS.map(level => (
                <button
                  key={level}
                  className={severity === level ? 'primary' : ''}
                  aria-pressed={severity === level}
                  onClick={() => setSeverity(current => (current === level ? '' : level))}
                >
                  {level.toLowerCase()}
                </button>
              ))}
            </div>
            <label className="row">
              <span className="visually-hidden">Filter by source</span>
              <select value={source} onChange={event => setSource(event.target.value)}>
                <option value="">Every source</option>
                {sources.map(name => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="muted mono" style={{ fontSize: '0.66rem', margin: '0.2rem 0 0.5rem' }}>
            Ordered by severity, then status.
          </p>
          {list.loading && !list.data ? <Loading what="incidents" /> : null}
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.data && rows.length === 0 ? (
            <Empty>
              {status === 'OPEN' && !severity && !source
                ? 'Nothing open.'
                : 'No incidents match these filters.'}
            </Empty>
          ) : null}
        </Body>

        {rows.length > 0 ? (
          <Body flush>
            <IncidentTable incidents={rows} />
          </Body>
        ) : null}

        {handled.length > 0 ? (
          <Body>
            <Disclosure summary="Acknowledged and resolved" count={handled.length} flush>
              <IncidentTable incidents={handled} />
            </Disclosure>
          </Body>
        ) : null}
        <Body>
          <p className="muted" style={{ fontSize: '0.7rem', margin: 0 }}>
            To find more, <Link to="/breach/assets">add assets</Link> or <Link to="/breach/import">import a dump</Link>.
          </p>
        </Body>
        {rows.length >= LIST_LIMIT ? (
          <Body>
            <p className="muted">Showing the {LIST_LIMIT} worst first; narrow by asset to see the rest.</p>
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
