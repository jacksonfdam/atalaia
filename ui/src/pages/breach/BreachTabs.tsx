import { NavLink, useLocation } from 'react-router-dom';
import { scopedSearch, useAssetScope } from '../../hooks/assetScope';

/**
 * Sub-navigation shared by every Breach Monitor page.
 *
 * The section is one entry in the main sidebar; these tabs move between its
 * views without leaving it. Incidents come first, because they are what needs
 * action, and the tab stays lit on an incident's own page.
 */
const TABS = [
  { to: '/breach', label: 'Incidents', end: true },
  { to: '/breach/assets', label: 'Assets' },
  { to: '/breach/sources', label: 'Sources' },
  { to: '/breach/import', label: 'Import' },
];

export function BreachTabs() {
  const { pathname } = useLocation();
  const onIncident = pathname.startsWith('/breach/incidents');
  const [assetId] = useAssetScope();

  return (
    <nav className="tabs" aria-label="Breach Monitor">
      {TABS.map(tab => (
        <NavLink
          key={tab.to}
          to={{ pathname: tab.to, search: scopedSearch(assetId) }}
          end={tab.end}
          className={({ isActive }) => (isActive || (onIncident && tab.to === '/breach') ? 'active' : '')}
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
