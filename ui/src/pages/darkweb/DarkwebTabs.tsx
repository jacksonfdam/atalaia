import { NavLink } from 'react-router-dom';

/** Sub-navigation shared by the dark-web pages. */
const TABS = [
  { to: '/darkweb/catalog', label: 'Catalog' },
  { to: '/darkweb/investigations', label: 'Investigations' },
];

export function DarkwebTabs() {
  return (
    <nav className="tabs" aria-label="Dark web">
      {TABS.map(tab => (
        <NavLink key={tab.to} to={tab.to} className={({ isActive }) => (isActive ? 'active' : '')}>
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
