import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import {
  Window,
  Body,
  Loading,
  Notice,
  TableScroll,
  relativeTime,
  identifierProps,
} from '../../components/ui';
import type { BreachSource } from '../../types';
import { BreachTabs } from './BreachTabs';

/**
 * Breach sources: the manual importer and the licensed vendor connectors.
 *
 * Enable/disable each one; for a vendor, store an API key. The key is write-only
 * — the API returns "configured" plus a masked hint, never the value — and a key
 * pinned by an environment variable is read-only (the API answers 409).
 */
export function BreachSources({ onAuthLost }: { onAuthLost: () => void }) {
  const list = useApi<{ sources: BreachSource[] }>('/breach-monitor/sources', onAuthLost);
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function run(name: string, action: () => Promise<string>) {
    setBusy(name);
    setMessage(null);
    try {
      setMessage({ kind: 'ok', text: await action() });
      list.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function toggle(source: BreachSource) {
    await run(source.name, async () => {
      await api.patch(`/breach-monitor/sources/${source.name}`, { enabled: !source.enabled });
      return `${source.label} ${source.enabled ? 'disabled' : 'enabled'}`;
    });
  }

  function openConfig(source: BreachSource) {
    if (expanded === source.name) {
      setExpanded(null);
      return;
    }
    setExpanded(source.name);
    setKeyDraft('');
    setUrlDraft('');
  }

  async function saveKey(source: BreachSource, event: FormEvent) {
    event.preventDefault();
    await run(source.name, async () => {
      const body: Record<string, unknown> = {};
      if (keyDraft.trim()) body.apiKey = keyDraft.trim();
      if (urlDraft.trim()) body.baseUrl = urlDraft.trim();
      await api.put(`/breach-monitor/sources/${source.name}/config`, body);
      setExpanded(null);
      setKeyDraft('');
      return `${source.label} configuration saved`;
    });
  }

  async function clearKey(source: BreachSource) {
    if (!window.confirm(`Clear the stored API key for ${source.label}?`)) return;
    await run(source.name, async () => {
      await api.put(`/breach-monitor/sources/${source.name}/config`, { apiKey: '' });
      return `${source.label} key cleared`;
    });
  }

  return (
    <>
      <BreachTabs />

      <Window
        title="BREACH_SOURCES.CFG"
        note={list.data ? `${list.data.sources.length} sources` : undefined}
        accent="var(--accent-secondary)"
      >
        <Body>
          <p className="muted" style={{ marginBottom: '0.5rem' }}>
            Manual import needs no key. Vendor connectors read a licensed API — store its key here;
            it is encrypted at rest and never shown again.
          </p>

          {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.loading && !list.data ? <Loading what="sources" /> : null}

          {list.data ? (
            <div className="grid cols-2" style={{ marginTop: '0.4rem' }}>
              {list.data.sources.map(source => (
                <div
                  key={source.name}
                  className="stat"
                  style={{ opacity: source.enabled ? 1 : 0.72, display: 'block' }}
                >
                  <div className="row">
                    <strong style={{ fontSize: '0.85rem' }}>{source.label}</strong>
                    <span className="mono" style={{ fontSize: '0.62rem' }}>
                      {source.tier}
                    </span>
                    <span className="spacer" />
                    <button disabled={busy === source.name} onClick={() => toggle(source)}>
                      {source.enabled ? 'Disable' : 'Enable'}
                    </button>
                  </div>

                  <div className="row" style={{ marginTop: '0.3rem', gap: '0.6rem' }}>
                    <span className="mono" style={{ fontSize: '0.62rem' }}>
                      {source.kind}
                    </span>
                    {source.requiresKey ?? source.kind === 'vendor' ? (
                      source.hasKey ? (
                        <span className="mono" style={{ fontSize: '0.62rem', color: 'var(--health-ok)' }}>
                          key {source.keyHint ?? 'configured'}
                        </span>
                      ) : (
                        <span className="muted" style={{ fontSize: '0.62rem' }}>
                          no key
                        </span>
                      )
                    ) : null}
                    {source.envLocked ? (
                      <span className="muted" style={{ fontSize: '0.62rem' }}>
                        env-pinned
                      </span>
                    ) : null}
                  </div>

                  {source.unconfiguredReason ? (
                    <p className="muted" style={{ marginTop: '0.3rem' }}>
                      {source.unconfiguredReason}
                    </p>
                  ) : null}

                  {source.requiresKey ?? source.kind === 'vendor' ? (
                    <div className="row" style={{ marginTop: '0.3rem', gap: '0.3rem' }}>
                      <button
                        disabled={busy === source.name || source.envLocked}
                        onClick={() => openConfig(source)}
                      >
                        {source.envLocked ? 'Pinned by env' : expanded === source.name ? 'Cancel' : source.hasKey ? 'Replace key' : 'Set key'}
                      </button>
                      {source.hasKey && !source.envLocked ? (
                        <button disabled={busy === source.name} onClick={() => clearKey(source)}>
                          Clear
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {expanded === source.name && !source.envLocked ? (
                    <form onSubmit={e => saveKey(source, e)} style={{ marginTop: '0.4rem' }}>
                      <label style={{ display: 'block' }}>
                        API key
                        <input
                          {...identifierProps}
                          type="password"
                          value={keyDraft}
                          onChange={e => setKeyDraft(e.target.value)}
                          placeholder="paste vendor key"
                          style={{ width: '100%' }}
                        />
                      </label>
                      <label style={{ display: 'block', marginTop: '0.3rem' }}>
                        Base URL (optional)
                        <input
                          {...identifierProps}
                          value={urlDraft}
                          onChange={e => setUrlDraft(e.target.value)}
                          placeholder="override endpoint"
                          style={{ width: '100%' }}
                        />
                      </label>
                      <button
                        className="primary"
                        type="submit"
                        disabled={busy === source.name || !keyDraft.trim()}
                        style={{ marginTop: '0.4rem' }}
                      >
                        Save key
                      </button>
                    </form>
                  ) : null}

                  {source.updatedAt ? (
                    <p className="muted mono" style={{ marginTop: '0.3rem', fontSize: '0.62rem' }}>
                      {source.enabled ? 'enabled' : 'disabled'}
                      {source.updatedBy ? ` by ${source.updatedBy}` : ''} · {relativeTime(source.updatedAt)}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </Body>
      </Window>
    </>
  );
}
