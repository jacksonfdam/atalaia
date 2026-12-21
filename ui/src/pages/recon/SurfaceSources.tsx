import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import { Body, Loading, Notice, Window, identifierProps } from '../../components/ui';
import type { SurfaceSourceView } from './types';

/**
 * The attack surface's passive sources: Certificate Transparency for
 * subdomains and certificates, InternetDB and Shodan for ports and services,
 * RDAP for a domain's registration.
 * Each one reads a third party's published data and never sends a packet to
 * the hosts. A key is write-only: stored encrypted, shown as a hint, and
 * read-only when the environment pins it (the API answers 409).
 */
export function SurfaceSources({ onAuthLost }: { onAuthLost: () => void }) {
  const list = useApi<{ enabled: boolean; sources: SurfaceSourceView[] }>('/recon-monitor/surface/sources', onAuthLost);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function save(source: SurfaceSourceView, body: Record<string, unknown>, done: string) {
    setBusy(source.name);
    setMessage(null);
    try {
      await api.put(`/recon-monitor/surface/sources/${source.name}`, body);
      setMessage({ kind: 'ok', text: done });
      setEditing(null);
      setKeyDraft('');
      list.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  function submitKey(source: SurfaceSourceView, event: FormEvent) {
    event.preventDefault();
    void save(source, { apiKey: keyDraft.trim() }, `${source.label} key saved`);
  }

  return (
    <Window title="SURFACE_SOURCES.CFG" note={list.data ? (list.data.enabled ? 'collection on' : 'collection off') : undefined} accent="var(--cyan)">
      <Body>
        <p className="muted" style={{ marginBottom: '0.5rem' }}>
          The attack surface reads these public sources about your owned domains. None of them sends anything to your hosts. Collection itself
          is switched on under Settings → General.
        </p>
        {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
        {list.error ? <Notice kind="error">{list.error}</Notice> : null}
        {list.loading && !list.data ? <Loading what="sources" /> : null}
        {list.data ? (
          <div className="grid cols-2">
            {list.data.sources.map(source => (
              <div key={source.name} className="stat" style={{ display: 'block', opacity: source.enabled ? 1 : 0.72 }}>
                <div className="row">
                  <strong style={{ fontSize: '0.85rem' }}>{source.label}</strong>
                  <span className="mono" style={{ fontSize: '0.62rem' }}>
                    {source.kinds.join(', ')}
                  </span>
                  <span className="spacer" />
                  <button
                    disabled={busy === source.name}
                    onClick={() => save(source, { enabled: !source.enabled }, `${source.label} ${source.enabled ? 'disabled' : 'enabled'}`)}
                  >
                    {source.enabled ? 'Disable' : 'Enable'}
                  </button>
                </div>
                <p className="muted" style={{ fontSize: '0.68rem', margin: '0.3rem 0' }}>
                  {source.note}
                </p>
                {source.enabled && source.unconfiguredReason ? <p className="muted">{source.unconfiguredReason}</p> : null}
                {source.keyOptional ? (
                  <p className="muted" style={{ fontSize: '0.68rem', margin: '0.2rem 0' }}>
                    Key optional: without one, queries are rate limited.
                  </p>
                ) : null}
                {source.requiresKey || source.keyOptional ? (
                  <>
                    <div className="row" style={{ gap: '0.5rem' }}>
                      <span className="mono" style={{ fontSize: '0.62rem' }}>
                        {source.hasKey ? `key ${source.keyHint ?? 'configured'}` : 'no key'}
                        {source.envLocked ? ' · env-pinned' : ''}
                      </span>
                      <button
                        disabled={busy === source.name || source.envLocked}
                        onClick={() => {
                          setEditing(editing === source.name ? null : source.name);
                          setKeyDraft('');
                        }}
                      >
                        {source.envLocked ? 'Pinned by env' : editing === source.name ? 'Cancel' : source.hasKey ? 'Replace key' : 'Set key'}
                      </button>
                      {source.hasKey && !source.envLocked ? (
                        <button disabled={busy === source.name} onClick={() => save(source, { apiKey: '' }, `${source.label} key cleared`)}>
                          Clear
                        </button>
                      ) : null}
                    </div>
                    {editing === source.name ? (
                      <form onSubmit={event => submitKey(source, event)} style={{ marginTop: '0.4rem' }}>
                        <label style={{ display: 'block' }}>
                          API key
                          <input
                            {...identifierProps}
                            type="password"
                            value={keyDraft}
                            onChange={event => setKeyDraft(event.target.value)}
                            style={{ width: '100%' }}
                          />
                        </label>
                        <button className="primary" type="submit" disabled={busy === source.name || !keyDraft.trim()} style={{ marginTop: '0.4rem' }}>
                          Save key
                        </button>
                      </form>
                    ) : null}
                  </>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </Body>
    </Window>
  );
}
