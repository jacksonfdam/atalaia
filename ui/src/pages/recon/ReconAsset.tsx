import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import {
  Window,
  Body,
  Loading,
  Notice,
  Empty,
  SeverityBadge,
  StatusBadge,
  formatDate,
  relativeTime,
  SEVERITY_COLOR,
} from '../../components/ui';
import { AiRiskBadge, AssessmentPanel } from '../../components/AssessmentPanel';
import { AlertChip, Disclosure, PageHead, PanelTabs, severityRank } from '../../components/monitor';
import type { MonitoredAsset, SettingsPayload } from '../../types';
import { ReconTabs, ScanButton, isNewSince, useLastDorkRun, useReconThreshold } from './ReconTabs';
import { describe } from './ReconSurface';
import type { DorkFindingView, ReconRun, SurfaceChange, SurfaceKind, SurfacePayload } from './types';

type FindingTab = 'finding' | 'evidence' | 'fix' | 'ai';
type SurfaceTab = 'ports' | 'services' | 'certificates' | 'history';
type Tab = FindingTab | SurfaceTab;

const FINDING_TABS: { id: Tab; label: string }[] = [
  { id: 'finding', label: 'Finding' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'fix', label: 'How to fix' },
  { id: 'ai', label: 'AI assessment' },
];

const SURFACE_TABS: { id: Tab; label: string }[] = [
  { id: 'ports', label: 'Ports' },
  { id: 'services', label: 'Services' },
  { id: 'certificates', label: 'Certificates' },
  { id: 'history', label: 'Change history' },
];

const SURFACE_KIND: Record<Exclude<SurfaceTab, 'history'>, SurfaceKind> = {
  ports: 'port',
  services: 'service',
  certificates: 'certificate',
};

const isFindingTab = (tab: Tab): tab is FindingTab => FINDING_TABS.some(item => item.id === tab);

/**
 * One domain (or opted-in term) and its findings: the open ones listed on the
 * left, the chosen one on the right with its detail in tabs. The selection
 * lives in the URL (?finding=), so a link from the list lands on it.
 *
 * The same panel carries the domain's attack surface — its open ports,
 * services and certificates from the passive sources, and what changed when —
 * so it is there even for a domain with no findings.
 */
export function ReconAsset({ onAuthLost }: { onAuthLost: () => void }) {
  const { assetId } = useParams<{ assetId: string }>();
  const [params, setParams] = useSearchParams();
  const list = useApi<{ findings: DorkFindingView[] }>(
    assetId ? `/recon-monitor/findings?assetId=${encodeURIComponent(assetId)}` : null,
    onAuthLost
  );
  const settings = useApi<SettingsPayload>('/settings', onAuthLost);
  const breachOn = settings.data?.settings.find(item => item.key === 'breachMonitor.enabled')?.value === true;
  const assets = useApi<{ assets: MonitoredAsset[] }>(breachOn ? '/breach-monitor/assets' : null, onAuthLost);
  const threshold = useReconThreshold(onAuthLost);
  const lastDork = useLastDorkRun(onAuthLost);
  const surface = useApi<SurfacePayload>(assetId ? `/recon-monitor/surface?assetId=${encodeURIComponent(assetId)}` : null, onAuthLost);
  const changes = useApi<{ changes: SurfaceChange[] }>(
    assetId ? `/recon-monitor/surface/changes?assetId=${encodeURIComponent(assetId)}&limit=200` : null,
    onAuthLost
  );
  const [chosenTab, setTab] = useState<Tab>('finding');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [revealed, setRevealed] = useState<{ id: number; text: string } | null>(null);

  const findings = [...(list.data?.findings ?? [])].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity)
  );
  const open = findings.filter(f => f.status !== 'RESOLVED');
  const done = findings.filter(f => f.status === 'RESOLVED');
  const wanted = Number(params.get('finding'));
  const selected = findings.find(f => f.id === wanted) ?? open[0] ?? findings[0] ?? null;
  const asset = assets.data?.assets.find(a => String(a.id) === assetId);
  // With no finding to show, the panel opens on the surface.
  const tab: Tab = !selected && isFindingTab(chosenTab) ? 'ports' : chosenTab;
  const value = asset?.value ?? findings[0]?.assetValue ?? `asset #${assetId}`;

  function choose(id: number) {
    setParams({ finding: String(id) }, { replace: true });
    setMessage(null);
  }

  async function act(id: number, verb: 'acknowledge' | 'resolve') {
    setBusy(true);
    setMessage(null);
    try {
      await api.post(`/recon-monitor/findings/${id}/${verb}`);
      setMessage({ kind: 'ok', text: verb === 'acknowledge' ? 'Acknowledged.' : 'Resolved.' });
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      list.reload();
      setBusy(false);
    }
  }

  async function reveal(id: number) {
    setBusy(true);
    try {
      const { evidence } = await api.get<{ evidence: string }>(`/recon-monitor/findings/${id}/evidence`);
      setRevealed({ id, text: evidence });
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead
        crumbs={
          <>
            <Link to="/recon">Recon Monitor</Link> / {value}
          </>
        }
        title={<span className="mono">{value}</span>}
        meta={
          <>
            {asset ? <span className="badge">{asset.ownership === 'owned' ? 'owned' : 'third party'}</span> : null}
            <span className="muted" style={{ fontSize: '0.7rem' }}>
              {lastDork?.finishedAt ? `last scan ${relativeTime(lastDork.finishedAt)}` : 'not scanned yet'}
            </span>
            {selected ? <AlertChip notifiedAt={selected.notifiedAt} channels={selected.notifiedChannels} pending="Not alerted" /> : null}
            <span className="muted" style={{ fontSize: '0.68rem' }}>
              Recon alerts only on findings at {threshold} or above.
            </span>
          </>
        }
        actions={<ScanButton onAuthLost={onAuthLost} />}
      />

      <ReconTabs />

      {list.error ? <Notice kind="error">{list.error}</Notice> : null}
      {list.loading && !list.data ? <Loading what="findings" /> : null}
      {list.data || surface.data ? (
        <div className="split list-first">
          <Window title="OPEN_FINDINGS.LST" note={`${open.length}`} accent="var(--orange)">
            <Body>
              {open.length === 0 ? <Empty>{findings.length === 0 ? `No findings for ${value}.` : 'Nothing open.'}</Empty> : null}
              <FindingList findings={open} selected={selected?.id ?? null} onChoose={choose} lastDork={lastDork} />
              {done.length > 0 ? (
                <div style={{ marginTop: '0.5rem' }}>
                  <Disclosure summary="Resolved" count={done.length}>
                    <FindingList findings={done} selected={selected?.id ?? null} onChoose={choose} lastDork={lastDork} />
                  </Disclosure>
                </div>
              ) : null}
            </Body>
          </Window>

          <Window
            title={selected && isFindingTab(tab) ? 'FINDING.DAT' : 'SURFACE.DAT'}
            note={selected && isFindingTab(tab) ? `#${selected.id}` : 'PASSIVE'}
            accent={selected && isFindingTab(tab) ? SEVERITY_COLOR[selected.severity] ?? 'var(--severity-unknown)' : 'var(--cyan)'}
          >
            <Body>
              {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
              <PanelTabs
                label="Finding and surface detail"
                tabs={selected ? [...FINDING_TABS, ...SURFACE_TABS] : SURFACE_TABS}
                value={tab}
                onChange={setTab}
              >
                {tab !== 'history' && !isFindingTab(tab) ? (
                  <SurfaceTable surface={surface.data} kind={SURFACE_KIND[tab]} loading={surface.loading} />
                ) : null}
                {tab === 'history' ? <ChangeHistory changes={changes.data?.changes} loading={changes.loading} /> : null}
                {selected && tab === 'finding' ? (
                  <>
                    {selected.title ? (
                      <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>{selected.title}</h3>
                    ) : null}
                    <dl className="kv">
                      <dt>URL</dt>
                      <dd className="mono">
                        <a href={selected.url} target="_blank" rel="noreferrer noopener">
                          {selected.url}
                        </a>
                      </dd>
                      <dt>Category</dt>
                      <dd className="mono">{selected.category ?? '—'}</dd>
                      <dt>Provider</dt>
                      <dd className="mono">{selected.provider}</dd>
                      <dt>Verdict</dt>
                      <dd className="mono">{selected.verdict}</dd>
                      <dt>Reason</dt>
                      <dd>{selected.reason ?? '—'}</dd>
                      <dt>Severity</dt>
                      <dd className="row">
                        <SeverityBadge severity={selected.severity} />
                        <AiRiskBadge assessment={selected.assessment} />
                      </dd>
                      <dt>Status</dt>
                      <dd>
                        <StatusBadge status={selected.status} />
                      </dd>
                      <dt>First seen</dt>
                      <dd>{formatDate(selected.firstObservedAt)}</dd>
                      <dt>Last seen</dt>
                      <dd>{formatDate(selected.observedAt)}</dd>
                    </dl>
                    <div className="row" style={{ justifyContent: 'flex-end', marginTop: '0.7rem' }}>
                      {selected.status === 'OPEN' ? (
                        <button disabled={busy} onClick={() => act(selected.id, 'acknowledge')}>
                          Acknowledge
                        </button>
                      ) : null}
                      {selected.status !== 'RESOLVED' ? (
                        <button className="primary" disabled={busy} onClick={() => act(selected.id, 'resolve')}>
                          Resolve
                        </button>
                      ) : (
                        <span className="muted">Resolved — no further action.</span>
                      )}
                    </div>
                  </>
                ) : null}

                {selected && tab === 'evidence' ? (
                  <>
                    <pre className="evidence">
                      {revealed?.id === selected.id ? revealed.text : (selected.evidenceHint ?? '—')}
                    </pre>
                    <div className="row" style={{ marginTop: '0.5rem' }}>
                      {revealed?.id === selected.id ? (
                        <button onClick={() => setRevealed(null)}>Hide snippet</button>
                      ) : (
                        <button disabled={busy} onClick={() => reveal(selected.id)}>
                          Reveal snippet
                        </button>
                      )}
                      <span className="muted" style={{ fontSize: '0.68rem' }}>
                        A deliberate reveal: the raw snippet is never part of a list.
                      </span>
                    </div>
                  </>
                ) : null}

                {selected && tab === 'fix' ? (
                  selected.remediation ? (
                    <p className="prose" style={{ margin: 0 }}>
                      {selected.remediation}
                    </p>
                  ) : (
                    <Empty>The dork behind this finding has no remediation note.</Empty>
                  )
                ) : null}

                {selected && tab === 'ai' ? (
                  <AssessmentPanel
                    assessment={selected.assessment}
                    regeneratePath={`/recon-monitor/findings/${selected.id}/assessment`}
                    onRegenerated={list.reload}
                  />
                ) : null}
              </PanelTabs>
            </Body>
          </Window>
        </div>
      ) : null}
    </>
  );
}

const EMPTY_SURFACE: Partial<Record<SurfaceKind, string>> = {
  port: 'No open port reported. Ports come from the InternetDB and Shodan sources, off by default, under Providers.',
  service: 'No service reported. Services come from the InternetDB and Shodan sources, off by default, under Providers.',
  certificate: 'No unexpired certificate found in the Certificate Transparency logs yet.',
  subdomain: 'No subdomain found yet.',
};

function SurfaceTable({ surface, kind, loading }: { surface: SurfacePayload | null; kind: SurfaceKind; loading: boolean }) {
  if (loading && !surface) return <Loading what="surface" />;
  if (surface && !surface.enabled) {
    return <Empty>Attack surface collection is off. Turn it on under Settings → General; it reads passive sources only.</Empty>;
  }
  const rows = (surface?.items ?? []).filter(item => item.kind === kind);
  if (rows.length === 0) return <Empty>{EMPTY_SURFACE[kind] ?? 'Nothing reported yet.'}</Empty>;
  return (
    <>
      <ul className="surface-list">
        {rows.map(item => (
          <li key={item.id}>
            <span className="mono">{describe(item)}</span>
            <span className="muted">
              {item.source} · since {formatDate(item.firstSeenAt)}
            </span>
            {item.isNew ? <span className="badge new">New</span> : null}
          </li>
        ))}
      </ul>
      <p className="muted" style={{ fontSize: '0.66rem' }}>
        From public, passive sources{surface?.lastRun?.finishedAt ? `, last read ${relativeTime(surface.lastRun.finishedAt)}` : ''}. Nothing was
        sent to the hosts.
      </p>
    </>
  );
}

function ChangeHistory({ changes, loading }: { changes: SurfaceChange[] | undefined; loading: boolean }) {
  if (loading && !changes) return <Loading what="history" />;
  if (!changes || changes.length === 0) return <Empty>No change recorded yet.</Empty>;
  return (
    <ol className="timeline">
      {changes.map(change => (
        <li key={change.id}>
          <time dateTime={change.at}>{formatDate(change.at)}</time>
          <span>
            {change.change === 'added' ? 'Appeared' : 'Gone'}: <span className="mono">{change.value}</span>{' '}
            <span className="muted">({change.kind})</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function FindingList({
  findings,
  selected,
  onChoose,
  lastDork,
}: {
  findings: DorkFindingView[];
  selected: number | null;
  onChoose: (id: number) => void;
  lastDork: ReconRun | null;
}) {
  return (
    <ul className="pick-list">
      {findings.map(finding => (
        <li key={finding.id}>
          <button
            type="button"
            aria-current={finding.id === selected ? 'true' : undefined}
            onClick={() => onChoose(finding.id)}
          >
            <span>{finding.url}</span>
            <span className="row">
              <SeverityBadge severity={finding.severity} />
              <StatusBadge status={finding.status} />
              {isNewSince(finding.firstObservedAt, lastDork) ? <span className="badge new">New</span> : null}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
