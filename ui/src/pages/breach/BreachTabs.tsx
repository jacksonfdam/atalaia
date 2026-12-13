import { NavLink } from 'react-router-dom';

/**
 * Sub-navigation shared by every Breach Monitor page.
 *
 * The section is one entry in the main sidebar; these tabs move between its
 * views without leaving it. `end` on Overview keeps it from staying active on
 * the deeper routes.
 */
const TABS = [
  { to: '/breach', label: 'Overview', end: true },
  { to: '/breach/assets', label: 'Assets' },
  { to: '/breach/incidents', label: 'Incidents' },
  { to: '/breach/sources', label: 'Sources' },
  { to: '/breach/import', label: 'Import' },
];

export function BreachTabs() {
  return (
    <nav className="tabs" aria-label="Breach Monitor">
      {TABS.map(tab => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end}
          className={({ isActive }) => (isActive ? 'active' : '')}
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
