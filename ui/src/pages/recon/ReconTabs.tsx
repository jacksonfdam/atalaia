import { NavLink } from 'react-router-dom';

/**
 * Sub-navigation shared by every Recon Monitor page. The section is one entry in
 * the main sidebar; these tabs move between its views without leaving it.
 *
 * Providers and Findings are active mode; Overview and Catalog are passive.
 */
const TABS = [
  { to: '/recon', label: 'Overview', end: true },
  { to: '/recon/builder', label: 'Builder' },
  { to: '/recon/catalog', label: 'Catalog' },
  { to: '/recon/providers', label: 'Providers' },
  { to: '/recon/findings', label: 'Findings' },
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
