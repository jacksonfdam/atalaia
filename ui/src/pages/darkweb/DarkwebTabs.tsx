import { NavLink } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import type { SettingsPayload } from '../../types';

/**
 * Sub-navigation shared by the dark-web pages. The catalog belongs to the
 * Breach Monitor and investigations have their own flag, so each tab shows
 * only when its feature is on.
 */
export function DarkwebTabs() {
  const settings = useApi<SettingsPayload>('/settings');
  const on = (key: string) => settings.data?.settings.find(item => item.key === key)?.value === true;
  const tabs = [
    { to: '/darkweb/catalog', label: 'Catalog', show: on('breachMonitor.enabled') },
    { to: '/darkweb/investigations', label: 'Investigations', show: on('darkweb.investigationsEnabled') },
  ].filter(tab => tab.show);

  return (
    <nav className="tabs" aria-label="Dark web">
      {tabs.map(tab => (
        <NavLink key={tab.to} to={tab.to} className={({ isActive }) => (isActive ? 'active' : '')}>
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
