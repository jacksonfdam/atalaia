import { lazy, Suspense, useCallback, useEffect, useState, type ComponentType } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { TopBar } from './components/TopBar';
import { scopedSearch, useAssetScope } from './hooks/assetScope';
import { auth, type SessionInfo } from './api/client';
import { useApi } from './hooks/useApi';
import { useSettingsChanged } from './hooks/settingsChanged';
import { useDesktopAlerts } from './hooks/useDesktopAlerts';
import { Login } from './pages/Login';
import { Loading } from './components/ui';
import type { FeedHealthReport, SettingsPayload, Stats } from './types';

/**
 * Each page is its own chunk, fetched the first time its route is visited, so
 * the sign-in screen and the first page do not pay for the whole console. The
 * pages are named exports, hence the `default` adapter.
 */
function page<P extends object>(
  load: () => Promise<Record<string, unknown>>,
  name: string
) {
  return lazy(async () => ({ default: (await load())[name] as ComponentType<P> }));
}

type AuthProps = { onAuthLost: () => void };

const Overview = page<AuthProps>(() => import('./pages/Overview'), 'Overview');
const Vulnerabilities = page<AuthProps>(() => import('./pages/Vulnerabilities'), 'Vulnerabilities');
const VulnDetail = page<AuthProps>(() => import('./pages/VulnDetail'), 'VulnDetail');
const Reports = page<AuthProps>(() => import('./pages/Reports'), 'Reports');
const Search = page<AuthProps>(() => import('./pages/Search'), 'Search');
const Repositories = page<AuthProps>(() => import('./pages/Repositories'), 'Repositories');
const RepositoryDetail = page<AuthProps>(() => import('./pages/RepositoryDetail'), 'RepositoryDetail');
const Settings = page<AuthProps & { session: SessionInfo }>(() => import('./pages/Settings'), 'Settings');

const BreachAssets = page<AuthProps>(() => import('./pages/breach/BreachAssets'), 'BreachAssets');
const BreachIncidents = page<AuthProps>(() => import('./pages/breach/BreachIncidents'), 'BreachIncidents');
const BreachIncidentDetail = page<AuthProps>(
  () => import('./pages/breach/BreachIncidentDetail'),
  'BreachIncidentDetail'
);
const BreachSources = page<AuthProps>(() => import('./pages/breach/BreachSources'), 'BreachSources');
const BreachImport = page<AuthProps>(() => import('./pages/breach/BreachImport'), 'BreachImport');

const DarkwebMentions = page<AuthProps>(() => import('./pages/darkweb/DarkwebMentions'), 'DarkwebMentions');
const DarkwebAlertDetail = page<AuthProps>(() => import('./pages/darkweb/DarkwebAlertDetail'), 'DarkwebAlertDetail');
const DarkwebCatalog = page<AuthProps>(() => import('./pages/darkweb/DarkwebCatalog'), 'DarkwebCatalog');
const DarkwebInvestigations = page<AuthProps>(() => import('./pages/darkweb/DarkwebInvestigations'), 'DarkwebInvestigations');
const DarkwebInvestigationDetail = page<AuthProps>(() => import('./pages/darkweb/DarkwebInvestigationDetail'), 'DarkwebInvestigationDetail');

const ReconBuilder = page<AuthProps>(() => import('./pages/recon/ReconBuilder'), 'ReconBuilder');
const ReconCatalog = page<AuthProps>(() => import('./pages/recon/ReconCatalog'), 'ReconCatalog');
const ReconProviders = page<AuthProps>(() => import('./pages/recon/ReconProviders'), 'ReconProviders');
const ReconFindings = page<AuthProps>(() => import('./pages/recon/ReconFindings'), 'ReconFindings');
const ReconSurface = page<AuthProps>(() => import('./pages/recon/ReconSurface'), 'ReconSurface');
const ReconChecks = page<AuthProps>(() => import('./pages/recon/ReconChecks'), 'ReconChecks');
const ReconAsset = page<AuthProps>(() => import('./pages/recon/ReconAsset'), 'ReconAsset');

type NavItem = {
  to: string;
  label: string;
  icon: string;
  end?: boolean;
  flag?: 'breach' | 'recon' | 'darkweb';
  group: 'main' | 'monitoring' | 'foot';
};

/**
 * The sidebar, in the order it reads: the product's own pages, then the
 * MONITORING group (each entry exists only while its monitor is on), then
 * Settings at the bottom. Feed sources live under Settings now.
 */
const NAV: NavItem[] = [
  { to: '/', label: 'Overview', icon: '▦', end: true, group: 'main' },
  { to: '/vulnerabilities', label: 'Vulnerabilities', icon: '⚠', group: 'main' },
  { to: '/repositories', label: 'Repositories', icon: '⌂', group: 'main' },
  { to: '/reports', label: 'Reports', icon: '☰', group: 'main' },
  { to: '/breach', label: 'Breach', icon: '⚿', flag: 'breach', group: 'monitoring' },
  { to: '/darkweb', label: 'Dark Web', icon: '◐', flag: 'darkweb', group: 'monitoring' },
  { to: '/recon', label: 'Recon', icon: '◎', flag: 'recon', group: 'monitoring' },
  { to: '/settings', label: 'Settings', icon: '⚙', group: 'foot' },
];

/** Names for pages that are not in the sidebar. */
const EXTRA_LABELS: Record<string, string> = { search: 'Search' };

const APP_TITLE = 'Atalaia Console';

/**
 * What the browser tab, the history entry and a screen reader's page-change
 * announcement call the current page. A single-page app never reloads, so
 * nothing else would ever change it.
 */
function titleFor(pathname: string): string {
  const [section, detail] = pathname.split('/').filter(Boolean);
  const entry = NAV.find(item => (item.to === '/' ? !section : item.to === `/${section}`));
  const label = entry?.label ?? (section ? EXTRA_LABELS[section] : undefined);
  const parts = [
    // A CVE id names the page better than the section it lives in.
    section === 'vulnerabilities' && detail ? decodeURIComponent(detail) : null,
    label,
    APP_TITLE,
  ];
  return parts.filter(Boolean).join(' · ');
}

/**
 * The current section's name, used for the page's single `<h1>`. Each page is
 * built from panels (each an `<h2>`), so without this the outline would have no
 * top level. It is visually hidden because the active nav item already names
 * the section on screen.
 */
function sectionLabel(pathname: string): string {
  const [section] = pathname.split('/').filter(Boolean);
  const entry = NAV.find(item => (item.to === '/' ? !section : item.to === `/${section}`));
  return entry?.label ?? (section ? EXTRA_LABELS[section] : undefined) ?? APP_TITLE;
}

function Shell({ onAuthLost, session }: { onAuthLost: () => void; session: SessionInfo }) {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = titleFor(pathname);
  }, [pathname]);

  const stats = useApi<Stats>('/stats', onAuthLost);
  const health = useApi<FeedHealthReport>('/feeds/health', onAuthLost);
  const settings = useApi<SettingsPayload>('/settings', onAuthLost);
  // The flags below decide which routes exist, so a switch saved in Settings
  // has to reach them now, not on the next page load.
  useSettingsChanged(settings.reload);

  // The Breach Monitor is a feature-flagged section: its nav entry and routes
  // only exist when the flag is on, mirroring the API, which answers 403 when
  // off.
  const breachEnabled =
    settings.data?.settings.find(item => item.key === 'breachMonitor.enabled')?.value === true;

  // The Recon Monitor is on by default, so its nav entry and routes show unless
  // the flag is explicitly off — matching the API, which defaults enabled.
  const reconEnabled =
    settings.data?.settings.find(item => item.key === 'reconMonitor.enabled')?.value !== false;

  // Dark Web holds the catalog (a Breach Monitor feature) and investigations
  // (their own flag): the section shows when either is on, each tab with its own.
  const investigationsEnabled =
    settings.data?.settings.find(item => item.key === 'darkweb.investigationsEnabled')?.value === true;

  const flags: Record<'breach' | 'recon' | 'darkweb', boolean> = {
    breach: breachEnabled,
    recon: reconEnabled,
    darkweb: breachEnabled || investigationsEnabled,
  };

  // Runs wherever the operator is in the console, not only on the
  // notifications page.
  useDesktopAlerts();

  const degraded = (health.data?.feeds ?? []).filter(
    feed => feed.status === 'ERROR' || feed.status === 'EMPTY' || feed.status === 'NOT_CONFIGURED'
  ).length;

  // Feed sources moved under Settings, so a degraded feed is counted there.
  const tallies: Record<string, number | undefined> = {
    '/vulnerabilities': stats.data?.byStatus.OPEN,
    '/settings': degraded || undefined,
  };

  // The asset chosen in the top bar follows the operator from page to page.
  const [assetId] = useAssetScope();
  const navLink = (item: NavItem) => (
    <NavLink
      key={item.to}
      to={{ pathname: item.to, search: scopedSearch(assetId) }}
      end={item.end}
      className={({ isActive }) => (isActive ? 'active' : '')}
    >
      <span className="nav-label">
        <span className="nav-icon" aria-hidden="true">
          {item.icon}
        </span>
        {item.label}
      </span>
      {tallies[item.to] ? <span className="tally">{tallies[item.to]}</span> : null}
    </NavLink>
  );
  const shown = (group: NavItem['group']) => NAV.filter(item => item.group === group && (!item.flag || flags[item.flag]));
  const monitoring = shown('monitoring');

  return (
    <div className="shell">
      <a
        className="skip-link"
        href="#main"
        onClick={event => {
          // Focus the target directly: a hash link would also rewrite the URL.
          event.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        Skip to main content
      </a>

      <aside className="sidebar">
        <span className="brand">
          Atalaia
          <small>Console</small>
        </span>

        <nav className="nav" aria-label="Main">
          {shown('main').map(navLink)}
          {monitoring.length > 0 ? (
            <>
              <p className="nav-group" id="nav-monitoring">
                Monitoring
              </p>
              <div className="nav" role="group" aria-labelledby="nav-monitoring">
                {monitoring.map(navLink)}
              </div>
            </>
          ) : null}
        </nav>

        <div className="sidebar-foot">
          <nav className="nav" aria-label="Account">
            {shown('foot').map(navLink)}
            <button
              type="button"
              className="nav-button"
              onClick={async () => {
                await auth.logout();
                onAuthLost();
              }}
            >
              <span className="nav-label">
                <span className="nav-icon" aria-hidden="true">
                  ⇥
                </span>
                Sign out
              </span>
            </button>
          </nav>

          <div className="sidebar-meta">{stats.data ? `${stats.data.total} CVEs tracked` : 'connecting…'}</div>

          {/* One passkey is a single point of failure that looks fine right up
              until the device is gone. Said here, on every page, until there
              are two. */}
          {(session.credentialCount ?? 0) <= 1 ? (
            <NavLink to="/settings/account" className="sidebar-warning">
              Only one passkey — add another
            </NavLink>
          ) : null}

          <div className="muted">{session.user?.username}</div>
        </div>
      </aside>

      <div className="content">
      <TopBar onAuthLost={onAuthLost} monitorsOn={breachEnabled || reconEnabled} />

      <main className="main" id="main" tabIndex={-1}>
        <h1 className="visually-hidden">{sectionLabel(pathname)}</h1>
        {/* The flagged routes depend on the settings: until they arrive, a deep
            link to /breach would match nothing but the catch-all and be sent
            home. So nothing routes until the flags are known. */}
        {!settings.data && !settings.error ? (
          <Loading what="console" />
        ) : (
        <Suspense fallback={<Loading what="page" />}>
          <Routes>
            <Route path="/" element={<Overview onAuthLost={onAuthLost} />} />
            <Route path="/vulnerabilities" element={<Vulnerabilities onAuthLost={onAuthLost} />} />
            <Route path="/vulnerabilities/:cveId" element={<VulnDetail onAuthLost={onAuthLost} />} />
            <Route path="/reports" element={<Reports onAuthLost={onAuthLost} />} />
            <Route path="/search" element={<Search onAuthLost={onAuthLost} />} />
            {/* Feed sources are configuration: they moved under Settings. */}
            <Route path="/feeds" element={<Navigate to="/settings/sources" replace />} />
            <Route path="/repositories" element={<Repositories onAuthLost={onAuthLost} />} />
            <Route path="/repositories/:id" element={<RepositoryDetail onAuthLost={onAuthLost} />} />
            {/* The breach section is feature-flagged: when off, the routes are
                not mounted and the catch-all sends any deep link back home. */}
            {breachEnabled ? (
              <>
                <Route path="/breach" element={<BreachIncidents onAuthLost={onAuthLost} />} />
                <Route path="/breach/assets" element={<BreachAssets onAuthLost={onAuthLost} />} />
                {/* The incident list is the section's landing page now; old links still land there. */}
                <Route path="/breach/incidents" element={<Navigate to="/breach" replace />} />
                <Route
                  path="/breach/incidents/:id"
                  element={<BreachIncidentDetail onAuthLost={onAuthLost} />}
                />
                <Route path="/breach/sources" element={<BreachSources onAuthLost={onAuthLost} />} />
                <Route path="/breach/import" element={<BreachImport onAuthLost={onAuthLost} />} />
                <Route path="/darkweb/catalog" element={<DarkwebCatalog onAuthLost={onAuthLost} />} />
                <Route path="/darkweb/alerts/:id" element={<DarkwebAlertDetail onAuthLost={onAuthLost} />} />
              </>
            ) : null}
            {investigationsEnabled ? (
              <>
                <Route path="/darkweb/investigations" element={<DarkwebInvestigations onAuthLost={onAuthLost} />} />
                <Route path="/darkweb/investigations/:id" element={<DarkwebInvestigationDetail onAuthLost={onAuthLost} />} />
              </>
            ) : null}
            {flags.darkweb ? (
              <Route
                path="/darkweb"
                element={
                  breachEnabled ? (
                    <DarkwebMentions onAuthLost={onAuthLost} />
                  ) : (
                    <Navigate to="/darkweb/investigations" replace />
                  )
                }
              />
            ) : null}
            {/* The recon section is feature-flagged like breach: when off, the
                routes are not mounted and the catch-all sends deep links home. */}
            {reconEnabled ? (
              <>
                <Route path="/recon" element={<ReconFindings onAuthLost={onAuthLost} />} />
                <Route path="/recon/surface" element={<ReconSurface onAuthLost={onAuthLost} />} />
                <Route path="/recon/checks" element={<ReconChecks onAuthLost={onAuthLost} />} />
                <Route path="/recon/assets/:assetId" element={<ReconAsset onAuthLost={onAuthLost} />} />
                <Route path="/recon/builder" element={<ReconBuilder onAuthLost={onAuthLost} />} />
                <Route path="/recon/catalog" element={<ReconCatalog onAuthLost={onAuthLost} />} />
                <Route path="/recon/providers" element={<ReconProviders onAuthLost={onAuthLost} />} />
                {/* Findings are the section's landing page now; old links still land there. */}
                <Route path="/recon/findings" element={<Navigate to="/recon" replace />} />
              </>
            ) : null}
            {/* Organizations and owners are configuration: they live in Settings
                now, and the old links still land where they moved to. */}
            <Route path="/organizations" element={<Navigate to="/settings/organizations" replace />} />
            <Route path="/owners" element={<Navigate to="/settings/slack" replace />} />
            <Route path="/settings" element={<Settings onAuthLost={onAuthLost} session={session} />} />
            <Route
              path="/settings/:tab"
              element={<Settings onAuthLost={onAuthLost} session={session} />}
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
        )}
      </main>
      </div>
    </div>
  );
}

export function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);

  const load = useCallback(() => {
    auth
      .session()
      .then(setSession)
      .catch(() => setSession({ authenticated: false }));
  }, []);

  useEffect(load, [load]);

  // Any 401 from the BFF drops the whole console back to the login screen,
  // rather than leaving individual panels showing an auth error.
  const onAuthLost = useCallback(() => setSession({ authenticated: false }), []);

  if (session === null) {
    return <div className="loading">Starting console…</div>;
  }

  if (!session.authenticated) {
    return <Login onAuthenticated={load} />;
  }

  return <Shell onAuthLost={onAuthLost} session={session} />;
}
