import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { api } from '../../api/client';
import { Window, Body, Loading, Notice, Empty, identifierProps } from '../../components/ui';
import { ReconTabs } from './ReconTabs';
import type { CatalogPayload, ChecklistPayload } from './types';

/**
 * The dork catalog: browse and search templates, switch one on or off, re-import
 * the bundled snapshot, and generate a per-domain recon checklist of scoped
 * search URLs to run by hand. The checklist is outbound-free — it only renders
 * links — so it accepts any domain the operator types.
 */
export function ReconCatalog({ onAuthLost }: { onAuthLost: () => void }) {
  const [params, setParams] = useSearchParams();
  const category = params.get('category') ?? '';
  const [search, setSearch] = useState('');

  const query = new URLSearchParams();
  if (category) query.set('category', category);
  if (search) query.set('search', search);
  const path = `/recon-monitor/catalog${query.toString() ? `?${query}` : ''}`;
  const catalog = useApi<CatalogPayload>(path, onAuthLost);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api.post<{ imported: number }>('/recon-monitor/catalog/refresh');
      setMessage(`Imported ${result.imported} templates.`);
      catalog.reload();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggle(id: number, enabled: boolean) {
    try {
      await api.patch(`/recon-monitor/catalog/${id}`, { enabled });
      catalog.reload();
    } catch (err) {
      setMessage((err as Error).message);
    }
  }

  const [domain, setDomain] = useState('');
  const [checklist, setChecklist] = useState<ChecklistPayload | null>(null);

  async function buildChecklist() {
    if (!domain.trim()) return;
    setMessage(null);
    try {
      setChecklist(await api.get<ChecklistPayload>(`/recon-monitor/checklist?domain=${encodeURIComponent(domain.trim())}`));
    } catch (err) {
      setMessage((err as Error).message);
    }
  }

  const templates = catalog.data?.templates ?? [];

  return (
    <>
      <ReconTabs />

      {message ? <Notice kind="ok">{message}</Notice> : null}
      {catalog.error ? <Notice kind="error">{catalog.error}</Notice> : null}

      <Window
        title="Catalog"
        actions={
          <button onClick={refresh} disabled={busy}>
            {busy ? 'Importing…' : 'Re-import'}
          </button>
        }
      >
        <Body>
          <div className="filters">
            <input
              placeholder="Search dorks…"
              value={search}
              onChange={e => setSearch(e.target.value)}
              {...identifierProps}
            />
            <input
              placeholder="Category"
              value={category}
              onChange={e => {
                const next = new URLSearchParams(params);
                if (e.target.value) next.set('category', e.target.value);
                else next.delete('category');
                setParams(next);
              }}
              {...identifierProps}
            />
          </div>

          {catalog.loading ? (
            <Loading what="catalog" />
          ) : templates.length === 0 ? (
            <Empty>No dorks match. Re-import the catalog to seed it.</Empty>
          ) : (
            <ul className="plain-list">
              {templates.map(t => (
                <li key={t.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={t.enabled}
                      onChange={e => toggle(t.id, e.target.checked)}
                    />{' '}
                    <strong>{t.title ?? t.externalId}</strong> <span className="muted">[{t.category}]</span>
                  </label>
                  <code className="dork">{t.dork}</code>
                </li>
              ))}
            </ul>
          )}
        </Body>
      </Window>

      <Window title="Recon checklist" note="passive — builds search URLs you run yourself" accent="var(--blue)">
        <Body>
          <div className="filters">
            <input
              placeholder="example.com"
              value={domain}
              onChange={e => setDomain(e.target.value)}
              {...identifierProps}
            />
            <button onClick={buildChecklist} disabled={!domain.trim()}>
              Generate
            </button>
          </div>

          {checklist ? (
            checklist.groups.length === 0 ? (
              <Empty>No enabled dorks to render.</Empty>
            ) : (
              checklist.groups.map(group => (
                <div key={group.category}>
                  <h3>{group.category}</h3>
                  <ul className="plain-list">
                    {group.items.map(item => (
                      <li key={item.id}>
                        {item.skipped ? (
                          <span className="muted">
                            {item.title ?? item.id} — skipped ({item.reason})
                          </span>
                        ) : (
                          <a href={item.url ?? undefined} target="_blank" rel="noreferrer">
                            {item.title ?? item.query}
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )
          ) : null}
        </Body>
      </Window>
    </>
  );
}
