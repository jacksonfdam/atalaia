import type { ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { PageHead } from '../../components/monitor';
import { useApi } from '../../hooks/useApi';
import type { SettingsPayload } from '../../types';

/**
 * Sub-navigation shared by the dark-web pages. Mentions and the catalog belong
 * to the Breach Monitor and investigations have their own flag, so each tab
 * shows only when its feature is on. A mention opens on its incident page,
 * where the Mentions tab stays lit.
 */
export function DarkwebTabs() {
  const settings = useApi<SettingsPayload>('/settings');
  const { pathname } = useLocation();
  const on = (key: string) => settings.data?.settings.find(item => item.key === key)?.value === true;
  const tabs = [
    { to: '/darkweb', label: 'Mentions', end: true, show: on('breachMonitor.enabled') },
    { to: '/darkweb/investigations', label: 'Investigations', show: on('darkweb.investigationsEnabled') },
    { to: '/darkweb/catalog', label: 'Catalog', show: on('breachMonitor.enabled') },
  ].filter(tab => tab.show);
  const onIncident = pathname.startsWith('/breach/incidents');

  return (
    <nav className="tabs" aria-label="Dark web">
      {tabs.map(tab => (
        <NavLink
          key={tab.to}
          to={tab.to}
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
          Each new mention or listing is a Breach Monitor incident and alerts Slack, Teams, Discord and Telegram once.
          Investigations do not alert.
        </span>
      }
      actions={actions}
    />
  );
}
