import { useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { scopedSearch, useAssetScope } from '../../hooks/assetScope';
import { api } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import { Notice, parseTimestamp, relativeTime } from '../../components/ui';
import { PageHead } from '../../components/monitor';
import type { BreachScanState, SettingsPayload } from '../../types';
import type { ReconRun } from './types';

/**
 * Sub-navigation shared by every Recon Monitor page. The section is one entry in
 * the main sidebar; these tabs move between its views without leaving it.
 * Findings are the landing page, because they are what needs action, and the
 * tab stays lit on a domain's own page. The asset chosen in the top bar is kept.
 */
const TABS = [
  { to: '/recon/surface', label: 'Surface' },
  { to: '/recon/checks', label: 'Checks' },
  { to: '/recon', label: 'Findings', end: true },
  { to: '/recon/builder', label: 'Builder' },
  { to: '/recon/catalog', label: 'Catalog' },
  { to: '/recon/providers', label: 'Providers' },
];

export function ReconTabs() {
  const { pathname } = useLocation();
  const onAsset = pathname.startsWith('/recon/assets');
  const [assetId] = useAssetScope();

  return (
    <nav className="tabs" aria-label="Recon Monitor">
      {TABS.map(tab => (
        <NavLink
          key={tab.to}
          to={{ pathname: tab.to, search: scopedSearch(assetId) }}
          end={tab.end}
          className={({ isActive }) => (isActive || (onAsset && tab.to === '/recon') ? 'active' : '')}
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}

/** The alert threshold as configured (reconMonitor.notifyMinSeverity), HIGH by default. */
export function useReconThreshold(onAuthLost?: () => void): string {
  const settings = useApi<SettingsPayload>('/settings', onAuthLost);
  const value = settings.data?.settings.find(item => item.key === 'reconMonitor.notifyMinSeverity')?.value;
  return typeof value === 'string' && value ? value : 'HIGH';
}

/**
 * The active scan: its state (GET) and the button that queues it (POST, 202,
 * 409 when one is already running). The scan is detached, so the button only
 * starts it.
 */
export function ScanButton({ onAuthLost, onStarted }: { onAuthLost?: () => void; onStarted?: () => void }) {
  const scan = useApi<BreachScanState>('/recon-monitor/scan', onAuthLost);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function run() {
    setBusy(true);
    setMessage(null);
    try {
      await api.post('/recon-monitor/scan');
      setMessage({ kind: 'ok', text: 'Recon scan queued. It runs in the background.' });
      scan.reload();
      onStarted?.();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const state = scan.data;
  return (
    <>
      <button className="primary" disabled={busy || state?.running} onClick={run}>
        {state?.running ? 'Scanning…' : 'Run scan'}
      </button>
      <span className="muted mono" style={{ fontSize: '0.64rem' }}>
        {state?.running
          ? `scan started ${relativeTime(state.startedAt)}`
          : state?.lastRun
            ? `last scan ${relativeTime(state.lastRun.finishedAt)}${state.lastRun.ok ? '' : ' (failed)'}`
            : 'not scanned yet'}
      </span>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
    </>
  );
}

/** The latest finished active (dork) scan: what "new since the last scan" is measured against. */
export function useLastDorkRun(onAuthLost?: () => void): ReconRun | null {
  const runs = useApi<{ runs: ReconRun[] }>('/recon-monitor/runs?kind=dork&limit=1', onAuthLost);
  return runs.data?.runs[0] ?? null;
}

/** A finding first observed during or after the last scan started is new since it. */
export function isNewSince(firstObservedAt: string | null | undefined, run: ReconRun | null): boolean {
  if (!firstObservedAt || !run) return false;
  return parseTimestamp(firstObservedAt).getTime() >= parseTimestamp(run.startedAt).getTime();
}

/** The section's page head, the same on every list page of it. */
export function ReconHead({ onAuthLost, actions }: { onAuthLost?: () => void; actions?: ReactNode }) {
  const threshold = useReconThreshold(onAuthLost);
  return (
    <PageHead
      title="Recon Monitor"
      subtitle="Exposures of your own domains found by targeted search queries (dorks)."
      meta={
        <span className="muted" style={{ fontSize: '0.7rem' }}>
          A new finding at {threshold} or above alerts Slack, Teams, Discord and Telegram once; below that it is listed
          here only.
        </span>
      }
      actions={actions ?? <ScanButton onAuthLost={onAuthLost} />}
    />
  );
}
