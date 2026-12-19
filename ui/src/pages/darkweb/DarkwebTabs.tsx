import type { ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { PageHead } from '../../components/monitor';
import { useApi } from '../../hooks/useApi';
import { scopedSearch, useAssetScope } from '../../hooks/assetScope';
import type { SettingsPayload } from '../../types';

/**
 * Sub-navigation shared by the dark-web pages. Alerts and the catalog belong
 * to the Breach Monitor and investigations have their own flag, so each tab
 * shows only when its feature is on. The Alerts tab stays lit on an alert's
 * own page. The asset chosen in the top bar is kept.
 */
export function DarkwebTabs() {
  const settings = useApi<SettingsPayload>('/settings');
  const { pathname } = useLocation();
  const [assetId] = useAssetScope();
  const on = (key: string) => settings.data?.settings.find(item => item.key === key)?.value === true;
  const tabs = [
    { to: '/darkweb', label: 'Alerts', end: true, show: on('breachMonitor.enabled') },
    { to: '/darkweb/investigations', label: 'Investigations', show: on('darkweb.investigationsEnabled') },
    { to: '/darkweb/catalog', label: 'Catalog', show: on('breachMonitor.enabled') },
  ].filter(tab => tab.show);
  const onIncident = pathname.startsWith('/darkweb/alerts');

  return (
    <nav className="tabs" aria-label="Dark web">
      {tabs.map(tab => (
        <NavLink
          key={tab.to}
          to={{ pathname: tab.to, search: scopedSearch(assetId) }}
          end={tab.end}
          className={({ isActive }) => (isActive || (onIncident && tab.to === '/darkweb') ? 'active' : '')}
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}

/** The section's page head, the same on every list page of it. */
export function DarkwebHead({ actions }: { actions?: ReactNode }) {
  return (
    <PageHead
      title="Dark Web"
      subtitle="Mentions of your assets on onion search engines and ransomware leak sites, read over Tor."
      meta={
        <span className="muted" style={{ fontSize: '0.7rem' }}>
          Each new mention or listing alerts Slack, Teams, Discord and Telegram once — including one an investigation turns up that
          names a monitored asset.
        </span>
      }
      actions={actions}
    />
  );
}
