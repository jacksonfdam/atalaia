import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import { useAssetScope } from '../../hooks/assetScope';
import { Body, Empty, Loading, Notice, SeverityBadge, StatusBadge, Window, relativeTime } from '../../components/ui';
import { AiRiskBadge } from '../../components/AssessmentPanel';
import { Disclosure } from '../../components/monitor';
import type { BreachScanState, ScopeAsset, SettingsPayload } from '../../types';
import { ReconHead, ReconTabs, isNewSince, useLastDorkRun } from './ReconTabs';
import { daysUntil, unavailableOf } from '../../lib/registration';
import { archiveLink, groupByCategory, newInArchive, onlyInArchive, truncationOf } from '../../lib/archive';
import type { DorkFindingView, SurfaceChange, SurfaceItem, SurfaceKind, SurfacePayload, SurfaceUnavailable } from './types';

const KIND_LABEL: Record<SurfaceKind, string> = {
  subdomain: 'Subdomains discovered',
  certificate: 'Certificates',
  port: 'Open ports',
  service: 'Services',
  registrar: 'Registrar',
  nameserver: 'Nameservers',
  status: 'Status',
  expiry: 'Expiry',
  archived_host: 'Hosts only in the archive',
  archived_url: 'Archived URLs worth checking',
};
const KINDS: SurfaceKind[] = ['subdomain', 'certificate', 'port', 'service'];
/** The registration facts (RDAP), shown together in their own section rather than as lists. */
const REGISTRATION_KINDS: SurfaceKind[] = ['registrar', 'nameserver', 'status', 'expiry'];
/** What the Internet Archive remembers: once public, liveness unknown. Listed apart from live changes. */
const ARCHIVE_KINDS: SurfaceKind[] = ['archived_host', 'archived_url'];
/** The server's default for `reconMonitor.expiryWarnDays`, used until the setting loads. */
const DEFAULT_EXPIRY_WARN_DAYS = 30;
/** A section longer than this is cut, with a count of the rest. */
const PER_KIND = 100;

/**
 * The attack surface of each owned domain, as public passive sources see it:
 * subdomains and certificates from Certificate Transparency, and — when those
 * sources are on — the ports and services Shodan has already seen. Nothing is
 * ever sent to the hosts themselves.
 *
 * It opens on what changed since the last run: items that appeared, items that
 * went away, and recon findings first seen since the last active scan. The
 * asset chosen in the top bar scopes it.
 */
export function ReconSurface({ onAuthLost }: { onAuthLost: () => void }) {
  const [assetId] = useAssetScope();
  const [changedOnly, setChangedOnly] = useState(true);
  const scope = assetId !== null ? `&assetId=${assetId}` : '';
  const surface = useApi<SurfacePayload>(`/recon-monitor/surface?changed=${changedOnly}${scope}`, onAuthLost);
  const assets = useApi<{ assets: ScopeAsset[] }>('/search/assets', onAuthLost);
  const findings = useApi<{ findings: DorkFindingView[] }>(`/recon-monitor/findings?status=OPEN${scope}`, onAuthLost);
  const lastDork = useLastDorkRun(onAuthLost);
  const settings = useApi<SettingsPayload>('/settings', onAuthLost);
  const configuredDays = settings.data?.settings.find(item => item.key === 'reconMonitor.expiryWarnDays')?.value;
  const warnDays = typeof configuredDays === 'number' && configuredDays >= 0 ? configuredDays : DEFAULT_EXPIRY_WARN_DAYS;
  const [busy, setBusy] = useState<number | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function act(id: number, verb: 'acknowledge' | 'resolve') {
    setBusy(id);
    setMessage(null);
    try {
      await api.post(`/recon-monitor/findings/${id}/${verb}`);
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      findings.reload();
      setBusy(null);
    }
  }

  const data = surface.data;
  const domains = (assets.data?.assets ?? []).filter(
    asset => asset.enabled && asset.kind === 'DOMAIN' && (assetId === null || asset.id === assetId)
  );
  const owned = domains.filter(asset => asset.ownership !== 'third_party');
  const thirdParty = domains.filter(asset => asset.ownership === 'third_party');
  const fresh = (findings.data?.findings ?? []).filter(finding => isNewSince(finding.firstObservedAt, lastDork));

  return (
    <>
      <ReconHead onAuthLost={onAuthLost} actions={<SurfaceScanButton onAuthLost={onAuthLost} lastRun={data?.lastRun?.finishedAt ?? null} onStarted={surface.reload} />} />
      <ReconTabs />

      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {surface.error ? <Notice kind="error">{surface.error}</Notice> : null}
      {data && !data.enabled ? (
        <Notice>
          Attack surface collection is off. Turn it on under Settings → General (or with <span className="mono">RECON_SURFACE_ENABLED</span>),
          and choose its sources under <Link to="/recon/providers">Providers</Link>. It reads public, passive sources only and never sends a packet
          to your hosts.
        </Notice>
      ) : null}
      {data?.lastRun && data.lastRun.status !== 'ok' ? (
        <Notice kind={data.lastRun.status === 'failed' ? 'error' : 'warn'}>
          The last collection was {data.lastRun.status}
          {data.lastRun.error ? `: ${data.lastRun.error}` : ''}. What a failed source reports was left as it was, not read as gone.
        </Notice>
      ) : null}

      <label className="switch-bar">
        <input type="checkbox" checked={changedOnly} onChange={event => setChangedOnly(event.target.checked)} />
        <span>Show only what changed since the last scan</span>
      </label>

      {surface.loading && !data ? <Loading what="attack surface" /> : null}

      {data
        ? owned.map(asset => (
            <AssetSurface
              key={asset.id}
              asset={asset}
              items={data.items.filter(item => item.assetId === asset.id)}
              removed={data.removed.filter(change => change.assetId === asset.id)}
              unavailable={unavailableOf(data.lastRun?.summary).filter(entry => entry.domain === asset.value)}
              truncated={truncationOf(data.lastRun?.summary, asset.value)}
              warnDays={warnDays}
              findings={fresh.filter(finding => finding.assetId === asset.id)}
              changedOnly={changedOnly}
              busy={busy}
              onAct={act}
            />
          ))
        : null}

      {data && owned.length === 0 ? (
        <Window title="SURFACE.IDX" accent="var(--cyan)">
          <Body>
            <Empty>No owned domain is monitored{assetId !== null ? ' in this scope' : ''}. Add one under Breach → Assets.</Empty>
          </Body>
        </Window>
      ) : null}

      {thirdParty.map(asset => (
        <Window key={asset.id} title={asset.value.toUpperCase()} note="THIRD PARTY" accent="var(--pink)">
          <Body>
            <div className="row">
              <span className="mono">{asset.value}</span>
              <span className="badge">third party</span>
              <span className="muted" style={{ marginLeft: 'auto', fontSize: '0.72rem' }}>
                Third-party domain: watched for breaches and on the dark web, never searched by recon.
              </span>
            </div>
          </Body>
        </Window>
      ))}

      {changedOnly && data ? (
        <p className="desk-label">Unchanged items are hidden. Turn the filter off to see everything.</p>
      ) : null}
    </>
  );
}

function AssetSurface({
  asset,
  items,
  removed,
  unavailable,
  truncated,
  warnDays,
  findings,
  changedOnly,
  busy,
  onAct,
}: {
  asset: ScopeAsset;
  items: SurfaceItem[];
  removed: SurfaceChange[];
  unavailable: SurfaceUnavailable[];
  truncated: Array<'captures' | 'urls'>;
  warnDays: number;
  findings: DorkFindingView[];
  changedOnly: boolean;
  busy: number | null;
  onAct: (id: number, verb: 'acknowledge' | 'resolve') => void;
}) {
  const live = items.filter(item => !ARCHIVE_KINDS.includes(item.kind));
  const added = live.filter(item => item.isNew).length;
  const changes = added + removed.length + findings.length;
  const quiet = changes === 0;
  // Archive items never join the live count, but a new one is still something to look at.
  const archived = newInArchive(items);
  const archiveNote = archived > 0 ? `${archived} new in the archive` : null;

  return (
    <Window
      title={`SURFACE.IDX — ${asset.value.toUpperCase()}`}
      note={quiet ? (archiveNote ? `STABLE · ${archived} IN ARCHIVE` : 'STABLE') : `${changes} NEW`}
      accent={quiet ? 'var(--cyan)' : 'var(--orange)'}
    >
      <Body>
        <Disclosure
          open={!quiet || archived > 0}
          summary={
            <>
              <span className="mono">{asset.value}</span> <span className="badge">owned</span>
            </>
          }
          note={quiet ? (archiveNote ?? 'Nothing changed since the last scan') : `${changes} change${changes === 1 ? '' : 's'} since the last scan`}
        >
          {KINDS.map(kind => {
            const rows = items.filter(item => item.kind === kind);
            if (rows.length === 0) return null;
            return (
              <section key={kind} className="surface-section">
                <p className="label-small">{KIND_LABEL[kind]}</p>
                <ul className="surface-list">
                  {rows.slice(0, PER_KIND).map(item => (
                    <li key={item.id}>
                      <span className="mono">{describe(item)}</span>
                      <span className="muted">{item.source}</span>
                      {item.isNew ? <span className="badge new">New</span> : null}
                    </li>
                  ))}
                </ul>
                {rows.length > PER_KIND ? (
                  <p className="muted" style={{ fontSize: '0.68rem' }}>
                    and {rows.length - PER_KIND} more — <Link to={`/recon/assets/${asset.id}`}>see the domain</Link>
                  </p>
                ) : null}
              </section>
            );
          })}

          <Registration items={items} unavailable={unavailable} warnDays={warnDays} />

          <InArchive items={items} truncated={truncated} />

          {removed.length > 0 ? (
            <section className="surface-section">
              <p className="label-small">Gone since the last scan</p>
              <ul className="surface-list">
                {removed.map(change => (
                  <li key={change.id}>
                    <span className="mono removed">{change.value}</span>
                    <span className="muted">{change.kind}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {findings.length > 0 ? (
            <section className="surface-section">
              <p className="label-small">
                Recent findings <span className="badge new">New</span>
              </p>
              <ul className="surface-list">
                {findings.map(finding => (
                  <li key={finding.id}>
                    <span className="mono truncate">{finding.evidenceHint ?? finding.url}</span>
                    <span>{finding.category ?? '—'}</span>
                    <SeverityBadge severity={finding.severity} />
                    <AiRiskBadge assessment={finding.assessment} />
                    <StatusBadge status={finding.status} />
                    <span className="muted">first seen {relativeTime(finding.firstObservedAt)}</span>
                    <span className="row" style={{ marginLeft: 'auto' }}>
                      {finding.status === 'OPEN' ? (
                        <button disabled={busy === finding.id} onClick={() => onAct(finding.id, 'acknowledge')}>
                          Acknowledge
                        </button>
                      ) : null}
                      <button disabled={busy === finding.id} onClick={() => onAct(finding.id, 'resolve')}>
                        Resolve
                      </button>
                      <Link className="button" to={`/recon/assets/${asset.id}?finding=${finding.id}`} aria-label="Open finding">
                        ›
                      </Link>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {items.length === 0 && removed.length === 0 && findings.length === 0 && unavailable.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              {changedOnly ? 'Nothing changed since the last scan.' : 'Nothing collected for this domain yet.'}
            </p>
          ) : null}
        </Disclosure>
      </Body>
    </Window>
  );
}

/**
 * What the Internet Archive remembers about a domain, apart from the live surface:
 * hostnames nothing else still lists (takeover candidates) and archived URLs that
 * look sensitive. Archived means once public, never known to be live, and the
 * section says so. Collapsed, with its own count, and never part of the live
 * "N new" badge.
 */
function InArchive({ items, truncated }: { items: SurfaceItem[]; truncated: Array<'captures' | 'urls'> }) {
  const hosts = onlyInArchive(
    items.filter(item => item.kind === 'archived_host'),
    items.filter(item => item.kind === 'subdomain')
  );
  const groups = groupByCategory(items.filter(item => item.kind === 'archived_url'));
  const total = hosts.length + groups.reduce((sum, group) => sum + group.items.length, 0);
  if (total === 0 && truncated.length === 0) return null;

  return (
    <section className="surface-section">
      <Disclosure
        open={false}
        summary={<span className="label-small">In the archive</span>}
        note={`${total} item${total === 1 ? '' : 's'}`}
      >
        <p className="muted" style={{ fontSize: '0.72rem', margin: '0 0 0.4rem' }}>
          Archived items say a host or file was once public. They do not say it is still there.
        </p>
        {truncated.length > 0 ? (
          <p className="muted" style={{ fontSize: '0.72rem', margin: '0 0 0.4rem' }}>
            The list was cut ({truncated.map(what => (what === 'urls' ? 'URLs beyond the cap' : 'captures beyond the page cap')).join(', ')}): more may exist.
          </p>
        ) : null}
        {hosts.length > 0 ? (
          <>
            <p className="label-small">{KIND_LABEL.archived_host}</p>
            <ul className="surface-list">
              {hosts.map(host => (
                <li key={host.id}>
                  <span className="mono">{host.value}</span>
                  <span className="muted">first archived {String(host.details.firstCaptured ?? '')}</span>
                  {host.isNew ? <span className="badge new">New</span> : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {groups.map(group => (
          <div key={group.category}>
            <p className="label-small">
              {KIND_LABEL.archived_url} — {group.category}
            </p>
            <ul className="surface-list">
              {group.items.map(url => {
                const link = archiveLink(url);
                return (
                  <li key={url.id}>
                    <span className="mono">{url.value}</span>
                    <span className="badge" data-severity={String(url.details.severityHint ?? 'UNKNOWN')}>
                      {String(url.details.severityHint ?? 'UNKNOWN')}
                    </span>
                    <span className="muted">first archived {String(url.details.firstCaptured ?? '')}</span>
                    {link ? (
                      <a href={link} target="_blank" rel="noreferrer noopener">
                        first archived copy
                      </a>
                    ) : null}
                    {url.isNew ? <span className="badge new">New</span> : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </Disclosure>
    </section>
  );
}

/**
 * A domain's registration, from RDAP: registrar, nameservers, status and expiry,
 * with the expiry's days left highlighted when it is near or past. A domain RDAP
 * had no data for says why instead of showing an empty section.
 */
function Registration({ items, unavailable, warnDays }: { items: SurfaceItem[]; unavailable: SurfaceUnavailable[]; warnDays: number }) {
  const facts = items.filter(item => REGISTRATION_KINDS.includes(item.kind));
  if (facts.length === 0 && unavailable.length === 0) return null;
  const expiry = facts.find(item => item.kind === 'expiry');
  const left = expiry ? daysUntil(expiry.value) : null;

  return (
    <section className="surface-section">
      <p className="label-small">Registration</p>
      <ul className="surface-list">
        {REGISTRATION_KINDS.map(kind => {
          const rows = facts.filter(item => item.kind === kind);
          if (rows.length === 0) return null;
          return (
            <li key={kind}>
              <span className="muted">{KIND_LABEL[kind]}</span>
              <span className="mono">{rows.map(row => row.value).join(', ')}</span>
              {kind === 'expiry' && left !== null ? (
                <span className={left <= warnDays ? 'badge warn' : 'muted'}>
                  {left < 0 ? `expired ${-left} day${left === -1 ? '' : 's'} ago` : left === 0 ? 'expires today' : `${left} day${left === 1 ? '' : 's'} left`}
                </span>
              ) : null}
              {rows.some(row => row.isNew) ? <span className="badge new">New</span> : null}
            </li>
          );
        })}
        {unavailable.length > 0 ? (
          <li>
            <span className="muted">No registration data</span>
            <span>{[...new Set(unavailable.map(entry => entry.reason))].join('; ')}</span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

/** One line for an item: the value, with the detail that makes it readable. */
export function describe(item: SurfaceItem): string {
  const d = item.details as Record<string, unknown>;
  if (item.kind === 'certificate') {
    const names = Array.isArray(d.names) ? (d.names as string[]).slice(0, 3).join(', ') : '';
    return `${names || item.value}${d.issuer ? ` — ${String(d.issuer).replace(/^.*CN=/, '')}` : ''}${d.notAfter ? `, expires ${String(d.notAfter).slice(0, 10)}` : ''}`;
  }
  if (item.kind === 'port') {
    const hosts = Array.isArray(d.hosts) ? ` (${(d.hosts as string[]).join(', ')})` : '';
    return `${item.value}${d.transport ? `/${d.transport}` : ''}${hosts}`;
  }
  if (item.kind === 'service') {
    const name = [d.product, d.version].filter(Boolean).join(' ');
    return `${d.ip ?? ''}${d.port ? `:${d.port}` : ''} ${name || d.cpe || item.value}`.trim();
  }
  return item.value;
}

/** The surface collection: its state, and the button that queues it (409 while off or running). */
function SurfaceScanButton({
  onAuthLost,
  lastRun,
  onStarted,
}: {
  onAuthLost?: () => void;
  lastRun: string | null;
  onStarted?: () => void;
}) {
  const scan = useApi<BreachScanState>('/recon-monitor/surface/scan', onAuthLost);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const running = scan.data?.running === true;

  async function run() {
    setBusy(true);
    setMessage(null);
    try {
      await api.post('/recon-monitor/surface/scan');
      setMessage({ kind: 'ok', text: 'Collection queued. It runs in the background.' });
      scan.reload();
      onStarted?.();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <span className="muted mono" style={{ fontSize: '0.64rem' }}>
        {running ? 'collecting…' : lastRun ? `last scan ${relativeTime(lastRun)}` : 'not collected yet'}
      </span>
      <button className="primary" disabled={busy || running} onClick={run}>
        ▷ Run scan
      </button>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
    </>
  );
}
