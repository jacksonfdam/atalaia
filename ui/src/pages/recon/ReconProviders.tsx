import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import { Window, Body, Loading, Notice, relativeTime, identifierProps } from '../../components/ui';
import { ReconHead, ReconTabs } from './ReconTabs';
import { SurfaceSources } from './SurfaceSources';
import type { SearchProviderView } from './types';

/**
 * Search providers: the connectors active mode queries through.
 *
 * Enable/disable each and store its API key. The key is write-only — the API
 * returns "configured" plus a masked hint, never the value — and a key pinned by
 * an environment variable is read-only (the API answers 409). Fidelity is shown
 * because it decides a finding's verdict: a low-fidelity provider yields only
 * `unverified` findings.
 */
export function ReconProviders({ onAuthLost }: { onAuthLost: () => void }) {
  const list = useApi<{ providers: SearchProviderView[] }>('/recon-monitor/providers', onAuthLost);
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

  async function toggle(provider: SearchProviderView) {
    await run(provider.name, async () => {
      await api.patch(`/recon-monitor/providers/${provider.name}`, { enabled: !provider.enabled });
      return `${provider.label} ${provider.enabled ? 'disabled' : 'enabled'}`;
    });
  }

  function openConfig(provider: SearchProviderView) {
    if (expanded === provider.name) {
      setExpanded(null);
      return;
    }
    setExpanded(provider.name);
    setKeyDraft('');
    setUrlDraft('');
  }

  async function saveKey(provider: SearchProviderView, event: FormEvent) {
    event.preventDefault();
    await run(provider.name, async () => {
      const body: Record<string, unknown> = {};
      if (keyDraft.trim()) body.apiKey = keyDraft.trim();
      if (urlDraft.trim()) body.baseUrl = urlDraft.trim();
      await api.put(`/recon-monitor/providers/${provider.name}`, body);
      setExpanded(null);
      setKeyDraft('');
      return `${provider.label} configuration saved`;
    });
  }

  async function clearKey(provider: SearchProviderView) {
    if (!window.confirm(`Clear the stored API key for ${provider.label}?`)) return;
    await run(provider.name, async () => {
      await api.put(`/recon-monitor/providers/${provider.name}`, { apiKey: '' });
      return `${provider.label} key cleared`;
    });
  }

  return (
    <>
      <ReconHead onAuthLost={onAuthLost} />
      <ReconTabs />

      <Window
        title="RECON_PROVIDERS.CFG"
        note={list.data ? `${list.data.providers.length} providers` : undefined}
        accent="var(--accent-secondary)"
      >
        <Body>
          <p className="muted" style={{ marginBottom: '0.5rem' }}>
            Active mode queries these on a schedule. All are off until you add a key — it is
            encrypted at rest and never shown again. Fidelity sets a finding&apos;s verdict.
          </p>

          {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.loading && !list.data ? <Loading what="providers" /> : null}

          {list.data ? (
            <div className="grid cols-2" style={{ marginTop: '0.4rem' }}>
              {list.data.providers.map(provider => (
                <div
                  key={provider.name}
                  className="stat"
                  style={{ opacity: provider.enabled ? 1 : 0.72, display: 'block' }}
                >
                  <div className="row">
                    <strong style={{ fontSize: '0.85rem' }}>{provider.label}</strong>
                    <span className="mono" style={{ fontSize: '0.62rem' }}>
                      {provider.fidelity} fidelity
                    </span>
                    <span className="spacer" />
                    <button disabled={busy === provider.name} onClick={() => toggle(provider)}>
                      {provider.enabled ? 'Disable' : 'Enable'}
                    </button>
                  </div>

                  <div className="row" style={{ marginTop: '0.3rem', gap: '0.6rem' }}>
                    {provider.hasKey ? (
                      <span className="mono" style={{ fontSize: '0.62rem', color: 'var(--health-ok)' }}>
                        key {provider.keyHint ?? 'configured'}
                      </span>
                    ) : (
                      <span className="muted" style={{ fontSize: '0.62rem' }}>
                        no key
                      </span>
                    )}
                    {provider.envLocked ? (
                      <span className="muted" style={{ fontSize: '0.62rem' }}>
                        env-pinned
                      </span>
                    ) : null}
                  </div>

                  {provider.unconfiguredReason && provider.enabled ? (
                    <p className="muted" style={{ marginTop: '0.3rem' }}>
                      {provider.unconfiguredReason}
                    </p>
                  ) : null}

                  <div className="row" style={{ marginTop: '0.3rem', gap: '0.3rem' }}>
                    <button
                      disabled={busy === provider.name || !provider.editable}
                      onClick={() => openConfig(provider)}
                    >
                      {provider.envLocked
                        ? 'Pinned by env'
                        : expanded === provider.name
                          ? 'Cancel'
                          : provider.hasKey
                            ? 'Replace key'
                            : 'Set key'}
                    </button>
                    {provider.hasKey && provider.editable ? (
                      <button disabled={busy === provider.name} onClick={() => clearKey(provider)}>
                        Clear
                      </button>
                    ) : null}
                  </div>

                  {expanded === provider.name && provider.editable ? (
                    <form onSubmit={e => saveKey(provider, e)} style={{ marginTop: '0.4rem' }}>
                      <label style={{ display: 'block' }}>
                        API key
                        <input
                          {...identifierProps}
                          type="password"
                          value={keyDraft}
                          onChange={e => setKeyDraft(e.target.value)}
                          placeholder="paste provider key"
                          style={{ width: '100%' }}
                        />
                      </label>
                      <label style={{ display: 'block', marginTop: '0.3rem' }}>
                        Base URL / CSE id (optional)
                        <input
                          {...identifierProps}
                          value={urlDraft}
                          onChange={e => setUrlDraft(e.target.value)}
                          placeholder="override endpoint or cx"
                          style={{ width: '100%' }}
                        />
                      </label>
                      <button
                        className="primary"
                        type="submit"
                        disabled={busy === provider.name || !keyDraft.trim()}
                        style={{ marginTop: '0.4rem' }}
                      >
                        Save key
                      </button>
                    </form>
                  ) : null}

                  {provider.updatedAt ? (
                    <p className="muted mono" style={{ marginTop: '0.3rem', fontSize: '0.62rem' }}>
                      {provider.enabled ? 'enabled' : 'disabled'}
                      {provider.updatedBy ? ` by ${provider.updatedBy}` : ''} · {relativeTime(provider.updatedAt)}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </Body>
      </Window>

      <SurfaceSources onAuthLost={onAuthLost} />
    </>
  );
}
