import { useState } from 'react';
import { Link } from 'react-router-dom';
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
  relativeTime,
  TableScroll,
} from '../../components/ui';
import {
  DARKWEB_KINDS,
  Disclosure,
  SEVERITY_ORDER,
  incidentKind,
} from '../../components/monitor';
import type { BreachIncident, InvestigationSummary, SettingsPayload } from '../../types';
import { DarkwebHead, DarkwebTabs } from './DarkwebTabs';
import { STATUS_TEXT } from './investigationShared';

/** One request holds every dark-web alert the page shows; past this the list says so. */
const LIST_LIMIT = 500;
const RECENT_INVESTIGATIONS = 5;

type View = 'action' | 'all' | 'dismissed';
type Grouping = 'severity' | 'entity';

const VIEWS: { id: View; label: string }[] = [
  { id: 'action', label: 'Needs action' },
  { id: 'all', label: 'All' },
  { id: 'dismissed', label: 'Dismissed' },
];

/** Open and acknowledged alerts still need someone; a resolved one does not. */
const inView = (incident: BreachIncident, view: View) =>
  view === 'action'
    ? incident.status !== 'RESOLVED'
    : view === 'dismissed'
      ? incident.status === 'RESOLVED' && incident.resolution === 'dismissed'
      : true;

/**
 * The Dark Web's Alerts tab: mentions on onion search engines and ransomware
 * leak-site listings that name a monitored asset, including those an
 * investigation turned up. They are Breach Monitor incidents (the kind is in
 * the fingerprint), so they alert through the same path; they are triaged
 * here, on their own alert page.
 *
 * One request, worst first, scoped to the asset chosen in the top bar; every
 * view, group and count is computed from those rows.
 */
export function DarkwebMentions({ onAuthLost }: { onAuthLost: () => void }) {
  const [assetId] = useAssetScope();
  const [view, setView] = useState<View>('action');
  const [grouping, setGrouping] = useState<Grouping>('severity');
  const path = `/breach-monitor/incidents?kind=darkweb,ransomware&sort=severity&limit=${LIST_LIMIT}${assetId !== null ? `&assetId=${assetId}` : ''}`;
  const list = useApi<{ incidents: BreachIncident[] }>(path, onAuthLost);
  const settings = useApi<SettingsPayload>('/settings', onAuthLost);
  const investigationsOn =
    settings.data?.settings.find(item => item.key === 'darkweb.investigationsEnabled')?.value === true;

  const all = list.data?.incidents ?? [];
  const rows = all.filter(incident => inView(incident, view));
  const groups =
    grouping === 'severity'
      ? SEVERITY_ORDER.map(severity => ({
          key: severity,
          label: <SeverityBadge severity={severity} />,
          rows: rows.filter(row => row.severity === severity),
        }))
      : [...new Set(rows.map(entityOf))].sort().map(entity => ({
          key: entity,
          label: <span className="mono">{entity}</span>,
          rows: rows.filter(row => entityOf(row) === entity),
        }));
  const shown = groups.filter(group => group.rows.length > 0);

  return (
    <>
      <DarkwebHead
        actions={
          investigationsOn ? (
            <Link className="button primary" to="/darkweb/investigations">
              New investigation
            </Link>
          ) : null
        }
      />

      <DarkwebTabs />

      <div className="toolbar desk-toolbar">
        <div className="row" role="group" aria-label="Show">
          {VIEWS.map(item => (
            <button
              key={item.id}
              className={view === item.id ? 'primary' : ''}
              aria-pressed={view === item.id}
              onClick={() => setView(item.id)}
            >
              {item.label}
              {list.data ? ` (${all.filter(incident => inView(incident, item.id)).length})` : ''}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <div className="row" role="group" aria-label="Group by">
          <span className="desk-label">Group by</span>
          <button className={grouping === 'severity' ? 'primary' : ''} aria-pressed={grouping === 'severity'} onClick={() => setGrouping('severity')}>
            Severity
          </button>
          <button className={grouping === 'entity' ? 'primary' : ''} aria-pressed={grouping === 'entity'} onClick={() => setGrouping('entity')}>
            Entity
          </button>
        </div>
      </div>

      <Window
        title="ALERTS.LST"
        note={list.data ? `${rows.length}${all.length >= LIST_LIMIT ? '+' : ''} shown` : undefined}
        accent="var(--severity-critical)"
      >
        <Body>
          {list.loading && !list.data ? <Loading what="alerts" /> : null}
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.data && rows.length === 0 ? (
            <Empty>
              {view === 'action'
                ? 'Nothing needs action from the dark web.'
                : view === 'dismissed'
                  ? 'Nothing dismissed.'
                  : 'No dark-web mentions or ransomware listings yet. They come from the dark-web and ransomware sources under Breach → Sources, and from investigations whose results name an asset.'}
            </Empty>
          ) : null}

          {shown.map((group, index) => (
            <Disclosure
              key={`${grouping}:${group.key}`}
              summary={group.label}
              count={group.rows.length}
              open={grouping === 'severity' ? group.key === 'CRITICAL' || group.key === 'HIGH' : index < 3}
              flush
            >
              <TableScroll label={`Alerts: ${group.key}`}>
                <table>
                  <tbody>
                    {group.rows.map(row => (
                      <MentionRow key={row.id} incident={row} />
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </Disclosure>
          ))}

          {all.length >= LIST_LIMIT ? (
            <p className="muted" style={{ marginTop: '0.5rem' }}>
              Showing the {LIST_LIMIT} worst; choose an asset in the top bar to narrow it.
            </p>
          ) : null}
        </Body>
      </Window>

      {investigationsOn ? <RecentInvestigations onAuthLost={onAuthLost} /> : null}
    </>
  );
}

/** What an alert is about: the monitored asset it names. */
function entityOf(incident: BreachIncident): string {
  return incident.evidence?.assetValue ?? (incident.assetId !== null ? `asset #${incident.assetId}` : 'unlinked');
}

function MentionRow({ incident }: { incident: BreachIncident }) {
  const kind = incidentKind(incident.fingerprint) ?? '';
  return (
    <tr>
      <td className="tight">
        <span className="badge" data-kind={kind}>
          {DARKWEB_KINDS[kind]}
        </span>
      </td>
      <td className="tight mono">{incident.evidence?.assetValue ?? '—'}</td>
      <td>
        <Link to={`/darkweb/alerts/${incident.id}`}>{incident.title}</Link>
        {incident.evidence?.evidenceHint ? (
          <div className="muted mono truncate" style={{ fontSize: '0.62rem' }}>
            {incident.evidence.evidenceHint}
          </div>
        ) : null}
      </td>
      <td className="tight mono">{incident.sourceName}</td>
      <td className="tight">
        {incident.resolution === 'dismissed' ? <span className="badge">dismissed</span> : <StatusBadge status={incident.status} />}
      </td>
      <td className="tight">first seen {relativeTime(incident.firstSeenAt)}</td>
      <td className="tight">
        <Link className="button" to={`/darkweb/alerts/${incident.id}`}>
          Open ›
        </Link>
      </td>
    </tr>
  );
}

function RecentInvestigations({ onAuthLost }: { onAuthLost: () => void }) {
  const list = useApi<{ investigations: InvestigationSummary[] }>('/darkweb/investigations', onAuthLost);
  const rows = (list.data?.investigations ?? []).slice(0, RECENT_INVESTIGATIONS);

  return (
    <Window
      title="INVESTIGATIONS.LOG"
      accent="var(--violet)"
      actions={
        <Link className="button" to="/darkweb/investigations">
          View all
        </Link>
      }
    >
      {rows.length === 0 ? (
        <Body>
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.loading && !list.data ? <Loading what="investigations" /> : null}
          {list.data ? <Empty>No investigations yet.</Empty> : null}
        </Body>
      ) : null}
      {rows.length > 0 ? (
        <Body flush>
          <TableScroll label="Recent investigations">
            <table>
              <tbody>
                {rows.map(row => (
                  <tr key={row.id}>
                    <td className="mono">
                      <Link to={`/darkweb/investigations/${row.id}`}>{row.query}</Link>
                    </td>
                    <td className="tight">{row.preset}</td>
                    <td className="tight" title={STATUS_TEXT[row.status]}>
                      <StatusBadge status={row.status} />
                    </td>
                    <td className="tight">{row.result_count} results</td>
                    <td className="tight">started {relativeTime(row.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </Body>
      ) : null}
    </Window>
  );
}
