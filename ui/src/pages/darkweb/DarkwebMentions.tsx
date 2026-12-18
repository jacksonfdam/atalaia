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
import {
  DARKWEB_KINDS,
  Disclosure,
  SEVERITY_ORDER,
  incidentKind,
} from '../../components/monitor';
import type { BreachIncident, InvestigationSummary, SettingsPayload } from '../../types';
import { DarkwebHead, DarkwebTabs } from './DarkwebTabs';
import { STATUS_TEXT } from './investigationShared';

/** The incidents API returns the latest 200; the dark-web rows are a subset of those. */
const LIST_LIMIT = 200;
const RECENT_INVESTIGATIONS = 5;

/**
 * Dark-web mentions and ransomware leak-site listings that name a monitored
 * asset. They are Breach Monitor incidents (the kind is in the fingerprint),
 * so they alert through the same path and are triaged on the incident page.
 * Grouped by severity, the worst open first.
 */
export function DarkwebMentions({ onAuthLost }: { onAuthLost: () => void }) {
  const [needsAction, setNeedsAction] = useState(true);
  const path = needsAction ? '/breach-monitor/incidents?status=OPEN' : '/breach-monitor/incidents';
  const list = useApi<{ incidents: BreachIncident[] }>(path, onAuthLost);
  const settings = useApi<SettingsPayload>('/settings', onAuthLost);
  const investigationsOn =
    settings.data?.settings.find(item => item.key === 'darkweb.investigationsEnabled')?.value === true;

  const all = list.data?.incidents ?? [];
  const rows = all.filter(incident => (incidentKind(incident.fingerprint) ?? '') in DARKWEB_KINDS);
  const groups = SEVERITY_ORDER.map(severity => ({
    severity,
    rows: rows.filter(row => row.severity === severity),
  })).filter(group => group.rows.length > 0);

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

      <Window
        title="MENTIONS.LST"
        note={list.data ? `${rows.length} shown` : undefined}
        accent="var(--severity-critical)"
      >
        <Body>
          <div className="toolbar" role="group" aria-label="Filter">
            <button className={needsAction ? 'primary' : ''} aria-pressed={needsAction} onClick={() => setNeedsAction(true)}>
              Needs action
            </button>
            <button className={!needsAction ? 'primary' : ''} aria-pressed={!needsAction} onClick={() => setNeedsAction(false)}>
              All
            </button>
          </div>

          {list.loading && !list.data ? <Loading what="mentions" /> : null}
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.data && rows.length === 0 ? (
            <Empty>
              {needsAction
                ? 'Nothing open from the dark web.'
                : 'No dark-web mentions or ransomware listings yet. They come from the dark-web and ransomware sources under Breach Monitor → Sources.'}
            </Empty>
          ) : null}

          {groups.map(group => (
            <Disclosure
              key={group.severity}
              summary={<SeverityBadge severity={group.severity} />}
              count={group.rows.length}
              open={group.severity === 'CRITICAL' || group.severity === 'HIGH'}
              flush
            >
              <TableScroll label={`${group.severity} mentions`}>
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
              Read from the {LIST_LIMIT} most recently seen incidents.
            </p>
          ) : null}
        </Body>
      </Window>

      {investigationsOn ? <RecentInvestigations onAuthLost={onAuthLost} /> : null}
    </>
  );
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
        <Link to={`/breach/incidents/${incident.id}`}>{incident.title}</Link>
        {incident.evidence?.evidenceHint ? (
          <div className="muted mono" style={{ fontSize: '0.62rem' }}>
            {incident.evidence.evidenceHint}
          </div>
        ) : null}
      </td>
      <td className="tight mono">{incident.sourceName}</td>
      <td className="tight">
        <StatusBadge status={incident.status} />
      </td>
      <td className="tight">first seen {relativeTime(incident.firstSeenAt)}</td>
      <td className="tight">
        <Link className="button" to={`/breach/incidents/${incident.id}`}>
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
