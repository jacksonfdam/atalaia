import { NavLink } from 'react-router-dom';

/**
 * Sub-navigation shared by every Recon Monitor page. The section is one entry in
 * the main sidebar; these tabs move between its views without leaving it.
 *
 * Providers and Findings belong to active mode and are added with those pages.
 */
const TABS = [
  { to: '/recon', label: 'Overview', end: true },
  { to: '/recon/catalog', label: 'Catalog' },
];

export function ReconTabs() {
  return (
    <nav className="tabs" aria-label="Recon Monitor">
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
