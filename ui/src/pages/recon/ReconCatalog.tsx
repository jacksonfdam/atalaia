import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { api } from '../../api/client';
import { Window, Body, Loading, Notice, Empty, identifierProps } from '../../components/ui';
import { ReconHead, ReconTabs } from './ReconTabs';
import type { CatalogPayload, ChecklistPayload } from './types';

/**
 * The dork catalog: browse and search templates, switch one on or off, re-import
 * the bundled snapshot, and generate recon checklists of scoped search URLs to
 * run by hand. The checklist is outbound-free — it only renders links — so it
 * accepts any domains the operator types, one or a pasted list. Dorks for
 * technology the repositories do not use are left out unless asked for.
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

  const [onlyStack, setOnlyStack] = useState(false);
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

  async function setAll(enabled: boolean) {
    if (shown.length === 0) return;
    setMessage(null);
    try {
      await api.patch('/recon-monitor/catalog', { ids: shown.map(t => t.id), enabled });
      setMessage(`${enabled ? 'Enabled' : 'Disabled'} ${shown.length} dorks.`);
      catalog.reload();
    } catch (err) {
      setMessage((err as Error).message);
    }
  }

  const [domains, setDomains] = useState('');
  const [allDorks, setAllDorks] = useState(false);
  const [checklist, setChecklist] = useState<ChecklistPayload | null>(null);

  async function buildChecklist() {
    if (!domains.trim()) return;
    setMessage(null);
    try {
      setChecklist(await api.post<ChecklistPayload>('/recon-monitor/checklist', { domains, all: allDorks }));
    } catch (err) {
      setChecklist(null);
      setMessage((err as Error).message);
    }
  }

  const templates = catalog.data?.templates ?? [];
  const shown = onlyStack ? templates.filter(t => t.relevant) : templates;
  const stack = catalog.data?.stack;
  const enabledShown = shown.filter(t => t.enabled).length;

  return (
    <>
      <ReconHead onAuthLost={onAuthLost} />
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
            {stack?.filtered ? (
              <label>
                <input type="checkbox" checked={onlyStack} onChange={e => setOnlyStack(e.target.checked)} /> Only my stack
              </label>
            ) : null}
          </div>

          <div className="filters">
            <button onClick={() => setAll(true)} disabled={shown.length === 0 || enabledShown === shown.length}>
              Select all
            </button>
            <button onClick={() => setAll(false)} disabled={shown.length === 0 || enabledShown === 0}>
              Select none
            </button>
            <span className="muted">{enabledShown} of {shown.length} shown enabled</span>
          </div>

          {catalog.loading ? (
            <Loading what="catalog" />
          ) : shown.length === 0 ? (
            <Empty>No dorks match. Re-import the catalog to seed it.</Empty>
          ) : (
            <ul className="plain-list">
              {shown.map(t => (
                <li key={t.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={t.enabled}
                      onChange={e => toggle(t.id, e.target.checked)}
                    />{' '}
                    <strong>{t.title ?? t.externalId}</strong> <span className="muted">[{t.category}]</span>
                    {!t.relevant ? <span className="muted"> — not in your stack ({t.relevanceReason})</span> : null}
                  </label>
                  <code className="dork">{t.dork}</code>
                  {t.remediation ? (
                    <details>
                      <summary>How to fix</summary>
                      <p>{t.remediation}</p>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Body>
      </Window>

      <Window title="Recon checklist" note="passive — builds search URLs you run yourself" accent="var(--blue)">
        <Body>
          <textarea
            rows={4}
            placeholder={'One domain per line, or comma separated:\nexample.com\nexample.org'}
            value={domains}
            onChange={e => setDomains(e.target.value)}
            {...identifierProps}
          />
          <div className="filters">
            <button onClick={buildChecklist} disabled={!domains.trim()}>
              Generate
            </button>
            <label>
              <input type="checkbox" checked={allDorks} onChange={e => setAllDorks(e.target.checked)} /> Include dorks
              outside my stack
            </label>
          </div>

          {checklist ? (
            <>
              {checklist.invalid.length > 0 ? (
                <Notice kind="error">Not a domain, skipped: {checklist.invalid.join(', ')}</Notice>
              ) : null}
              {checklist.stack.filtered ? (
                <Notice>
                  Matched to the stack of {checklist.stack.repositories > 0 ? `${checklist.stack.repositories} repositories` : 'config/technologies.json'}.
                  {checklist.stack.omitted.length > 0 ? (
                    <details>
                      <summary>{checklist.stack.omitted.length} dorks left out</summary>
                      <ul className="plain-list">
                        {checklist.stack.omitted.map(o => (
                          <li key={o.id} className="muted">{o.title ?? o.id} — {o.reason}</li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </Notice>
              ) : (
                <Notice>
                  {allDorks ? 'Showing every enabled dork.' : 'No repositories imported yet, so the checklist cannot be matched to your stack.'}
                </Notice>
              )}
              {checklist.domains.map(entry => (
                <div key={entry.domain}>
                  <h3>{entry.domain}</h3>
                  {entry.groups.length === 0 ? (
                    <Empty>No enabled dorks to render.</Empty>
                  ) : (
                    entry.groups.map(group => (
                      <div key={group.category}>
                        <h4>{group.category}</h4>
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
                              {item.remediation ? (
                                <details>
                                  <summary>How to fix</summary>
                                  <p>{item.remediation}</p>
                                </details>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))
                  )}
                </div>
              ))}
            </>
          ) : null}
        </Body>
      </Window>
    </>
  );
}
