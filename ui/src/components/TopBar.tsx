import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { scopedSearch, useAssetScope } from '../hooks/assetScope';
import type { ScopeAsset } from '../types';

/**
 * The bar above every page: one search across the monitors, and the asset the
 * console is scoped to. Both live in the URL, so a result page or a scoped view
 * is a link you can send.
 */
export function TopBar({ onAuthLost, monitorsOn }: { onAuthLost: () => void; monitorsOn: boolean }) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [assetId, setAssetId] = useAssetScope();
  const assets = useApi<{ assets: ScopeAsset[] }>(monitorsOn ? '/search/assets' : null, onAuthLost);

  // The box shows the current query while on the results page, and clears elsewhere.
  const current = pathname === '/search' ? new URLSearchParams(search).get('q') ?? '' : '';
  const [term, setTerm] = useState(current);
  useEffect(() => setTerm(current), [current]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const q = term.trim();
    if (q.length < 2) return;
    navigate(`/search${scopedSearch(assetId, { q })}`);
  };

  const live = (assets.data?.assets ?? []).filter(asset => asset.enabled);

  return (
    <header className="topbar">
      <form className="topbar-search" role="search" onSubmit={submit}>
        <label htmlFor="global-search" className="visually-hidden">
          Search domains, emails, IPs or credentials
        </label>
        <span aria-hidden="true" className="topbar-search-icon">
          ⌕
        </span>
        <input
          id="global-search"
          type="search"
          value={term}
          onChange={event => setTerm(event.target.value)}
          placeholder="Search by domain, email, IP or credential…"
          minLength={2}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
        />
      </form>

      {monitorsOn ? (
        <label className="topbar-scope">
          <span className="visually-hidden">Scope the console to one asset</span>
          <select
            value={assetId ?? ''}
            onChange={event => setAssetId(event.target.value === '' ? null : Number(event.target.value))}
          >
            <option value="">All assets</option>
            {live.map(asset => (
              <option key={asset.id} value={asset.id}>
                {asset.label ? `${asset.label} — ${asset.value}` : asset.value}
              </option>
            ))}
            {/* A scope from a shared link that is not in the list still reads as what it is. */}
            {assetId !== null && !live.some(asset => asset.id === assetId) ? (
              <option value={assetId}>Asset #{assetId}</option>
            ) : null}
          </select>
        </label>
      ) : null}
    </header>
  );
}
