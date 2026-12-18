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
  SEVERITY_COLOR,
} from '../../components/ui';
import { AiRiskBadge, AssessmentPanel } from '../../components/AssessmentPanel';
import { AlertChip, Disclosure, PageHead, PanelTabs, severityRank } from '../../components/monitor';
import type { MonitoredAsset, SettingsPayload } from '../../types';
import { ReconTabs, ScanButton, useReconThreshold } from './ReconTabs';
import type { DorkFindingView } from './types';

type Tab = 'finding' | 'evidence' | 'fix' | 'ai';

const TABS: { id: Tab; label: string }[] = [
  { id: 'finding', label: 'Finding' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'fix', label: 'How to fix' },
  { id: 'ai', label: 'AI assessment' },
];

/**
 * One domain (or opted-in term) and its findings: the open ones listed on the
 * left, the chosen one on the right with its detail in tabs. The selection
 * lives in the URL (?finding=), so a link from the list lands on it.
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
  const [tab, setTab] = useState<Tab>('finding');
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
            {selected ? <AlertChip notifiedAt={selected.notifiedAt} pending="Not alerted" /> : null}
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
      {list.data && findings.length === 0 ? (
        <Window title="FINDINGS.LST" accent="var(--green)">
          <Body>
            <Empty>No findings for {value}.</Empty>
          </Body>
        </Window>
      ) : null}

      {selected ? (
        <div className="split list-first">
          <Window title="OPEN_FINDINGS.LST" note={`${open.length}`} accent="var(--orange)">
            <Body>
              {open.length === 0 ? <Empty>Nothing open.</Empty> : null}
              <FindingList findings={open} selected={selected.id} onChoose={choose} />
              {done.length > 0 ? (
                <div style={{ marginTop: '0.5rem' }}>
                  <Disclosure summary="Resolved" count={done.length}>
                    <FindingList findings={done} selected={selected.id} onChoose={choose} />
                  </Disclosure>
                </div>
              ) : null}
            </Body>
          </Window>

          <Window title="FINDING.DAT" note={`#${selected.id}`} accent={SEVERITY_COLOR[selected.severity] ?? 'var(--severity-unknown)'}>
            <Body>
              {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
              <PanelTabs label="Finding detail" tabs={TABS} value={tab} onChange={setTab}>
                {tab === 'finding' ? (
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

                {tab === 'evidence' ? (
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

                {tab === 'fix' ? (
                  selected.remediation ? (
                    <p className="prose" style={{ margin: 0 }}>
                      {selected.remediation}
                    </p>
                  ) : (
                    <Empty>The dork behind this finding has no remediation note.</Empty>
                  )
                ) : null}

                {tab === 'ai' ? (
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

function FindingList({
  findings,
  selected,
  onChoose,
}: {
  findings: DorkFindingView[];
  selected: number;
  onChoose: (id: number) => void;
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
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
