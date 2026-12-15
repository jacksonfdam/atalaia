import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { api } from '../../api/client';
import {
  Window,
  Body,
  Stat,
  BarRow,
  Loading,
  Notice,
  Empty,
  SeverityBadge,
  StatusBadge,
  SEVERITY_COLOR,
  relativeTime,
  TableScroll,
} from '../../components/ui';
import type { BreachOverviewPayload } from '../../types';
import { BreachTabs } from './BreachTabs';

const SEVERITY_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
const STATUS_ORDER = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'];
const STATUS_COLOR: Record<string, string> = {
  OPEN: 'var(--status-open)',
  ACKNOWLEDGED: 'var(--status-acknowledged)',
  RESOLVED: 'var(--status-resolved)',
};

/**
 * Breach Monitor dashboard: what is watched, what has been found, and whether
 * collection is running. Vendor collection is detached, so triggering it only
 * starts the job; the page reports progress on the next load.
 */
export function BreachOverview({ onAuthLost }: { onAuthLost: () => void }) {
  const overview = useApi<BreachOverviewPayload>('/breach-monitor/overview', onAuthLost);
  const [triggering, setTriggering] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function triggerScan() {
    setTriggering(true);
    setMessage(null);
    try {
      await api.post('/breach-monitor/scan');
      setMessage('Vendor collection started. It runs in the background — refresh in a minute.');
      overview.reload();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setTriggering(false);
    }
  }

  const data = overview.data;
  const incidents = data?.incidents;
  const maxStatus = Math.max(1, ...Object.values(incidents?.byStatus ?? {}));
  const maxSeverity = Math.max(1, ...Object.values(incidents?.bySeverity ?? {}));
  const scan = data?.scan;

  return (
    <>
      <BreachTabs />

      <Window
        title="BREACH_MONITOR.SYS"
        accent="var(--severity-critical)"
        note={scan?.running ? 'collecting…' : scan?.lastRun ? `last run ${relativeTime(scan.lastRun.finishedAt)}` : undefined}
        actions={
          <button onClick={triggerScan} disabled={triggering || scan?.running}>
            {triggering ? 'Starting…' : scan?.running ? 'Collecting…' : 'Collect now'}
          </button>
        }
      >
        <Body>
          {overview.loading && !data ? <Loading what="breach monitor" /> : null}
          {overview.error ? <Notice kind="error">{overview.error}</Notice> : null}
          {message ? <Notice>{message}</Notice> : null}
          {scan?.lastRun && !scan.lastRun.ok && scan.lastRun.error ? (
            <Notice kind="error">Last collection failed: {scan.lastRun.error}</Notice>
          ) : null}

          {data ? (
            <div className="grid cols-4" style={{ marginTop: '0.6rem' }}>
              <Stat label="Assets watched" value={data.assets.enabled} />
              <Stat label="Assets total" value={data.assets.total} />
              <Stat label="Incidents" value={incidents?.total ?? 0} />
              <Stat label="Open" value={incidents?.byStatus.OPEN ?? 0} />
            </div>
          ) : null}
        </Body>
      </Window>

      {data ? (
        <div className="grid cols-2">
          <Window title="BY_STATUS.DAT" accent="var(--accent-secondary)">
            <Body>
              {STATUS_ORDER.filter(s => incidents?.byStatus[s]).length === 0 ? (
                <Empty>No incidents yet.</Empty>
              ) : (
                STATUS_ORDER.map(status =>
                  incidents?.byStatus[status] ? (
                    <BarRow
                      key={status}
                      label={status}
                      count={incidents.byStatus[status]}
                      max={maxStatus}
                      color={STATUS_COLOR[status] ?? 'var(--accent-secondary)'}
                    />
                  ) : null
                )
              )}
            </Body>
          </Window>

          <Window title="BY_SEVERITY.DAT" accent="var(--severity-high)">
            <Body>
              {SEVERITY_ORDER.filter(s => incidents?.bySeverity[s]).length === 0 ? (
                <Empty>No incidents yet.</Empty>
              ) : (
                SEVERITY_ORDER.map(severity =>
                  incidents?.bySeverity[severity] ? (
                    <BarRow
                      key={severity}
                      label={severity}
                      count={incidents.bySeverity[severity]}
                      max={maxSeverity}
                      color={SEVERITY_COLOR[severity] ?? 'var(--severity-unknown)'}
                    />
                  ) : null
                )
              )}
            </Body>
          </Window>
        </div>
      ) : null}

      {data ? (
        <Window title="RECENT_INCIDENTS.LOG" accent="var(--accent-tertiary)">
          <Body flush>
            {data.recentIncidents.length === 0 ? (
              <Body>
                <Empty>Nothing found yet. Add assets, then import a dump or collect from a vendor.</Empty>
              </Body>
            ) : (
              <TableScroll label="Recent incidents">
                <table>
                  <thead>
                    <tr>
                      <th>Incident</th>
                      <th>Severity</th>
                      <th>Status</th>
                      <th>Source</th>
                      <th>Records</th>
                      <th>Seen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentIncidents.map(incident => (
                      <tr key={incident.id}>
                        <td>
                          <Link to={`/breach/incidents/${incident.id}`}>{incident.title}</Link>
                        </td>
                        <td className="tight">
                          <SeverityBadge severity={incident.severity} />
                        </td>
                        <td className="tight">
                          <StatusBadge status={incident.status} />
                        </td>
                        <td className="tight mono">{incident.sourceName}</td>
                        <td className="tight">{incident.recordCount}</td>
                        <td className="tight">{relativeTime(incident.lastSeenAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </Body>
        </Window>
      ) : null}

      {data ? (
        <Window title="SOURCE_COVERAGE.IDX" accent="var(--accent-secondary)">
          <Body flush>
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
                        {source.unconfiguredReason ? (
                          <div className="muted">{source.unconfiguredReason}</div>
                        ) : null}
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
          </Body>
        </Window>
      ) : null}
    </>
  );
}
