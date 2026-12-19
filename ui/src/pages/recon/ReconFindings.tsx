import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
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
  SEVERITY_COLOR,
  relativeTime,
  TableScroll,
} from '../../components/ui';
import { AiRiskBadge } from '../../components/AssessmentPanel';
import { Disclosure, severityRank } from '../../components/monitor';
import type { MonitoredAsset, SettingsPayload } from '../../types';
import { ReconHead, ReconTabs, ScanButton } from './ReconTabs';
import type { DorkFindingView } from './types';

type Card = { assetId: number; value: string; findings: DorkFindingView[] };

/**
 * The Recon Monitor's landing page: one card per domain with its findings,
 * worst first. Each row shows the masked evidence hint only; the raw snippet
 * is revealed on the domain's page, through a separate deliberate call.
 *
 * With the Breach Monitor on, the monitored assets fill in what the findings
 * alone cannot say: which domains were searched and found nothing, and which
 * are third-party domains Recon never searches.
 */
export function ReconFindings({ onAuthLost }: { onAuthLost: () => void }) {
  const [needsAction, setNeedsAction] = useState(true);
  const [assetId] = useAssetScope();
  const params = new URLSearchParams();
  if (needsAction) params.set('status', 'OPEN');
  if (assetId !== null) params.set('assetId', String(assetId));
  const path = `/recon-monitor/findings${params.size ? `?${params}` : ''}`;
  const list = useApi<{ findings: DorkFindingView[] }>(path, onAuthLost);
  const settings = useApi<SettingsPayload>('/settings', onAuthLost);
  const breachOn = settings.data?.settings.find(item => item.key === 'breachMonitor.enabled')?.value === true;
  const assets = useApi<{ assets: MonitoredAsset[] }>(breachOn ? '/breach-monitor/assets' : null, onAuthLost);
  const [busy, setBusy] = useState<number | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function act(id: number, verb: 'acknowledge' | 'resolve') {
    setBusy(id);
    setMessage(null);
    try {
      await api.post(`/recon-monitor/findings/${id}/${verb}`);
      setMessage({ kind: 'ok', text: `Finding ${id} ${verb}d.` });
      list.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
      list.reload();
    } finally {
      setBusy(null);
    }
  }

  const findings = list.data?.findings ?? [];
  const cards = groupByAsset(findings);
  const withFindings = new Set(cards.map(card => card.assetId));
  const live = (assets.data?.assets ?? []).filter(asset => asset.enabled && (assetId === null || asset.id === assetId));
  // What the scan searches: the operator's own domains, and terms opted in.
  const searched = live.filter(
    asset => (asset.kind === 'DOMAIN' && asset.ownership === 'owned') || (asset.kind !== 'DOMAIN' && asset.reconEnabled)
  );
  const quiet = searched.filter(asset => !withFindings.has(asset.id));
  const thirdParty = live.filter(asset => asset.kind === 'DOMAIN' && asset.ownership === 'third_party');

  return (
    <>
      <ReconHead onAuthLost={onAuthLost} actions={<ScanButton onAuthLost={onAuthLost} />} />
      <ReconTabs />

      <div className="toolbar" role="group" aria-label="Filter" style={{ marginBottom: 0 }}>
        <button className={needsAction ? 'primary' : ''} aria-pressed={needsAction} onClick={() => setNeedsAction(true)}>
          Needs action
        </button>
        <button className={!needsAction ? 'primary' : ''} aria-pressed={!needsAction} onClick={() => setNeedsAction(false)}>
          All
        </button>
      </div>

      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {list.error ? <Notice kind="error">{list.error}</Notice> : null}
      {list.loading && !list.data ? <Loading what="findings" /> : null}

      {list.data && cards.length === 0 ? (
        <Window title="RECON_FINDINGS.LOG" accent="var(--green)">
          <Body>
            <Empty>
              {needsAction
                ? 'Nothing open. Every domain searched so far came back clean, or was handled.'
                : 'No findings yet. Run a scan once a search provider is set up under Providers.'}
            </Empty>
          </Body>
        </Window>
      ) : null}

      {cards.map(card => (
        <Window
          key={card.assetId}
          title={card.value.toUpperCase()}
          note={`${card.findings.length} ${needsAction ? 'open' : 'shown'}`}
          accent={SEVERITY_COLOR[card.findings[0]?.severity] ?? 'var(--severity-unknown)'}
          actions={
            <Link className="button" to={`/recon/assets/${card.assetId}`}>
              Open domain ›
            </Link>
          }
        >
          <Body flush>
            <TableScroll label={`Findings for ${card.value}`}>
              <table>
                <tbody>
                  {card.findings.map(finding => (
                    <tr key={finding.id}>
                      <td>
                        <Link to={`/recon/assets/${card.assetId}?finding=${finding.id}`} className="mono">
                          {finding.url}
                        </Link>
                        <div className="muted" style={{ fontSize: '0.62rem' }}>
                          {finding.evidenceHint ? <span className="mono">{finding.evidenceHint} · </span> : null}
                          {finding.category ?? 'uncategorised'} · first seen {relativeTime(finding.firstObservedAt)}
                        </div>
                      </td>
                      <td className="tight">
                        <SeverityBadge severity={finding.severity} />
                      </td>
                      <td className="tight">
                        <AiRiskBadge assessment={finding.assessment} />
                      </td>
                      <td className="tight">
                        <StatusBadge status={finding.status} />
                      </td>
                      <td className="tight cell-actions">
                        {finding.status === 'OPEN' ? (
                          <button disabled={busy === finding.id} onClick={() => act(finding.id, 'acknowledge')}>
                            Acknowledge
                          </button>
                        ) : null}
                        {finding.status !== 'RESOLVED' ? (
                          <button disabled={busy === finding.id} onClick={() => act(finding.id, 'resolve')}>
                            Resolve
                          </button>
                        ) : null}
                        <Link className="button" to={`/recon/assets/${card.assetId}?finding=${finding.id}`}>
                          ›<span className="visually-hidden">Details</span>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </Body>
        </Window>
      ))}

      {quiet.length > 0 ? (
        <Disclosure summary={needsAction ? 'Nothing open' : 'No findings'} count={quiet.length}>
          <ul className="plain-list">
            {quiet.map(asset => (
              <li key={asset.id}>
                <Link to={`/recon/assets/${asset.id}`} className="mono">
                  {asset.value}
                </Link>{' '}
                <span className="muted">{asset.kind === 'DOMAIN' ? 'domain' : `${asset.kind.toLowerCase()} term`}</span>
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}

      {thirdParty.length > 0 ? (
        <Disclosure summary="Third-party domains" count={thirdParty.length} note="never searched by Recon">
          <p className="muted" style={{ marginTop: 0 }}>
            Watched by the Breach Monitor and on the dark web. Recon only searches domains you own.
          </p>
          <ul className="plain-list">
            {thirdParty.map(asset => (
              <li key={asset.id} className="mono">
                {asset.value}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </>
  );
}

/** One card per asset, worst finding first; cards ordered by their worst finding. */
function groupByAsset(findings: DorkFindingView[]): Card[] {
  const cards = new Map<number, Card>();
  for (const finding of findings) {
    const card = cards.get(finding.assetId) ?? { assetId: finding.assetId, value: finding.assetValue, findings: [] };
    card.findings.push(finding);
    cards.set(finding.assetId, card);
  }
  const bySeverity = (a: DorkFindingView, b: DorkFindingView) => severityRank(a.severity) - severityRank(b.severity);
  return [...cards.values()]
    .map(card => ({ ...card, findings: [...card.findings].sort(bySeverity) }))
    .sort((a, b) => bySeverity(a.findings[0], b.findings[0]) || a.value.localeCompare(b.value));
}
