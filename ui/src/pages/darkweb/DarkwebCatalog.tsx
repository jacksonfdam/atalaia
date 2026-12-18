import { useState } from 'react';
import { useApi } from '../../hooks/useApi';
import { api } from '../../api/client';
import { Window, Body, Loading, Notice, Empty, StatusBadge, relativeTime, TableScroll } from '../../components/ui';
import type { DarkwebCatalogPayload, DarkwebCatalogState, DarkwebEntryStatus } from '../../types';
import { DarkwebHead, DarkwebTabs } from './DarkwebTabs';

/**
 * The deepdarkCTI catalog as Atalaia last read it. Addresses are shown as text
 * to copy, never as links: most are onion services, and none of them should be
 * one click away from an operator's browser.
 */
export function DarkwebCatalog({ onAuthLost }: { onAuthLost: () => void }) {
  const [category, setCategory] = useState('search_engines');
  const [status, setStatus] = useState<'' | DarkwebEntryStatus>('');
  const query = new URLSearchParams({ category, ...(status ? { status } : {}) }).toString();
  const list = useApi<DarkwebCatalogPayload>(`/darkweb/catalog?${query}`, onAuthLost);
  const states = useApi<{ states: DarkwebCatalogState[] }>('/darkweb/catalog/state', onAuthLost);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const stateOf = (name: string) => states.data?.states.find(s => s.category === name);
  const current = stateOf(category);

  async function refresh() {
    setBusy(true);
    setMessage(null);
    try {
      await api.post('/darkweb/catalog/refresh');
      setMessage({ kind: 'ok', text: 'Refresh queued. Reload in a minute to see the new rows.' });
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DarkwebHead />
      <DarkwebTabs />
      <Window
        title="DARKWEB.CATALOG"
        note={list.data ? `${list.data.entries.length} shown` : undefined}
        actions={
          <div className="row" style={{ gap: '0.4rem' }}>
            <select value={category} onChange={e => setCategory(e.target.value)} aria-label="Category">
              {(list.data?.categories ?? [{ category, use: '' }]).map(c => (
                <option key={c.category} value={c.category}>
                  {c.category}
                </option>
              ))}
            </select>
            <select value={status} onChange={e => setStatus(e.target.value as '' | DarkwebEntryStatus)} aria-label="Status">
              <option value="">Any status</option>
              <option value="ONLINE">Online</option>
              <option value="OFFLINE">Offline</option>
              <option value="UNKNOWN">Unknown</option>
            </select>
            <button type="button" disabled={busy} onClick={refresh}>
              Refresh now
            </button>
          </div>
        }
      >
        <Body>
          {list.data ? (
            <p className="muted" style={{ fontSize: '0.75rem' }}>
              {list.data.categories.find(c => c.category === category)?.use}
              {current ? ` · last read ${relativeTime(current.refreshedAt)} · ${current.state}` : ' · never read'}
              {current?.error ? ` (${current.error})` : ''}
            </p>
          ) : null}
          {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.loading && !list.data ? <Loading what="catalog" /> : null}
          {list.data && list.data.entries.length === 0 ? (
            <Empty>Nothing here yet. Refresh the catalog to read deepdarkCTI.</Empty>
          ) : null}
        </Body>
        {list.data && list.data.entries.length > 0 ? (
          <Body flush>
            <TableScroll label="Catalog entries">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Status</th>
                    <th>Address</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.entries.map(entry => (
                    <tr key={entry.id}>
                      <td>{entry.name}</td>
                      <td className="tight">
                        <StatusBadge status={entry.status} />
                      </td>
                      <td className="mono" style={{ wordBreak: 'break-all', fontSize: '0.72rem' }}>
                        {entry.url}
                        {entry.isOnion ? <span className="muted"> · onion</span> : null}
                      </td>
                      <td className="tight" style={{ fontSize: '0.72rem' }}>
                        {entry.rssUrl ? <div className="mono">RSS {entry.rssUrl}</div> : null}
                        {entry.guardRejection ? <div className="muted">not fetched: {entry.guardRejection}</div> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </Body>
        ) : null}
        <Body>
          <p className="muted" style={{ fontSize: '0.68rem' }}>
            Lists from{' '}
            <a href="https://github.com/fastfire/deepdarkCTI" target="_blank" rel="noreferrer noopener">
              fastfire/deepdarkCTI
            </a>{' '}
            (GPL-3.0), read at runtime and not copied into Atalaia. Addresses are shown as text on purpose.
          </p>
        </Body>
      </Window>
    </>
  );
}

export default DarkwebCatalog;
