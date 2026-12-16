import { useState } from 'react';
import { Link } from 'react-router-dom';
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
import type { BreachIncident, IncidentStatus } from '../../types';
import { BreachTabs } from './BreachTabs';
import { AiRiskBadge } from '../../components/AssessmentPanel';

const FILTERS: { value: '' | IncidentStatus; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'OPEN', label: 'Open' },
  { value: 'ACKNOWLEDGED', label: 'Acknowledged' },
  { value: 'RESOLVED', label: 'Resolved' },
];

/** Incidents raised by the Breach Monitor, filterable by lifecycle status. */
export function BreachIncidents({ onAuthLost }: { onAuthLost: () => void }) {
  const [status, setStatus] = useState<'' | IncidentStatus>('');
  const path = status ? `/breach-monitor/incidents?status=${status}` : '/breach-monitor/incidents';
  const list = useApi<{ incidents: BreachIncident[] }>(path, onAuthLost);

  return (
    <>
      <BreachTabs />

      <Window
        title="INCIDENTS.LOG"
        note={list.data ? `${list.data.incidents.length} shown` : undefined}
        accent="var(--severity-high)"
        actions={
          <select value={status} onChange={e => setStatus(e.target.value as '' | IncidentStatus)}>
            {FILTERS.map(f => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        }
      >
        <Body flush>
          {list.loading && !list.data ? (
            <Body>
              <Loading what="incidents" />
            </Body>
          ) : null}
          {list.error ? (
            <Body>
              <Notice kind="error">{list.error}</Notice>
            </Body>
          ) : null}

          {list.data && list.data.incidents.length === 0 ? (
            <Body>
              <Empty>No incidents{status ? ` with status ${status}` : ''}.</Empty>
            </Body>
          ) : null}

          {list.data && list.data.incidents.length > 0 ? (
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
                    <th>First seen</th>
                    <th>Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.incidents.map(incident => (
                    <tr key={incident.id}>
                      <td>
                        <Link to={`/breach/incidents/${incident.id}`}>{incident.title}</Link>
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
                      <td className="tight">{relativeTime(incident.firstSeenAt)}</td>
                      <td className="tight">{relativeTime(incident.lastSeenAt)}</td>
                    </tr>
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
