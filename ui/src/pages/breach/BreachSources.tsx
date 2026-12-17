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
import type { BreachSource, BreachSourceRun } from '../../types';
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
  const [userDraft, setUserDraft] = useState('');
  const [passDraft, setPassDraft] = useState('');
  const [recipeDraft, setRecipeDraft] = useState('');
  const [sessionDraft, setSessionDraft] = useState('');
  const [subsDraft, setSubsDraft] = useState('');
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
    setUserDraft('');
    setPassDraft('');
    setRecipeDraft('');
    setSessionDraft('');
    setSubsDraft((source.subreddits ?? []).join('\n'));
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

  async function saveCredentials(source: BreachSource, event: FormEvent) {
    event.preventDefault();
    await run(source.name, async () => {
      await api.put(`/breach-monitor/sources/${source.name}/credentials`, {
        username: userDraft.trim(),
        password: passDraft,
      });
      setExpanded(null);
      setUserDraft('');
      setPassDraft('');
      return `${source.label} credentials saved`;
    });
  }

  async function clearCredentials(source: BreachSource) {
    if (!window.confirm(`Clear the stored forum credentials for ${source.label}?`)) return;
    await run(source.name, async () => {
      await api.put(`/breach-monitor/sources/${source.name}/credentials`, { username: '', password: '' });
      return `${source.label} credentials cleared`;
    });
  }

  async function saveRecipe(source: BreachSource) {
    await run(source.name, async () => {
      let recipe: unknown;
      try {
        recipe = JSON.parse(recipeDraft);
      } catch {
        throw new Error('Recipe must be valid JSON');
      }
      await api.put(`/breach-monitor/sources/${source.name}/recipe`, { recipe });
      return `${source.label} recipe saved`;
    });
  }

  async function saveSubs(source: BreachSource) {
    await run(source.name, async () => {
      const subreddits = subsDraft
        .split(/[\n,]/)
        .map(s => s.trim())
        .filter(Boolean);
      if (subreddits.length === 0) throw new Error('Add at least one subreddit');
      await api.put(`/breach-monitor/sources/${source.name}/settings`, { subreddits });
      setExpanded(null);
      return `${source.label} subreddits saved`;
    });
  }

  async function saveSession(source: BreachSource) {
    await run(source.name, async () => {
      await api.put(`/breach-monitor/sources/${source.name}/session`, { storageState: sessionDraft.trim() });
      setSessionDraft('');
      return `${source.label} session saved`;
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
            Manual import needs no key. Vendor connectors read a licensed API. Forum sources log in with
            your own account over Playwright — you accept each forum's terms and legal footing. Every
            secret is encrypted at rest and never shown again.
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
                    {source.isBrowser ? (
                      <>
                        <span
                          className="mono"
                          style={{ fontSize: '0.62rem', color: source.hasCredentials ? 'var(--health-ok)' : undefined }}
                        >
                          {source.hasCredentials ? `creds ${source.keyHint ?? 'set'}` : 'no creds'}
                        </span>
                        {source.name === 'playwright' ? (
                          <span
                            className="mono"
                            style={{ fontSize: '0.62rem', color: source.hasRecipe ? 'var(--health-ok)' : undefined }}
                          >
                            {source.hasRecipe ? 'recipe set' : 'no recipe'}
                          </span>
                        ) : null}
                        {source.hasSession ? (
                          <span className="mono" style={{ fontSize: '0.62rem' }}>
                            session set
                          </span>
                        ) : null}
                      </>
                    ) : null}
                    {source.envLocked || source.credsEnvLocked ? (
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

                  {source.statusNote ? (
                    <p className="muted" style={{ marginTop: '0.3rem' }}>
                      {source.statusNote}
                    </p>
                  ) : null}

                  <LastRun run={source.lastRun ?? null} />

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

                  {source.name === 'reddit' ? (
                    <>
                      <div className="row" style={{ marginTop: '0.3rem', gap: '0.6rem' }}>
                        <span
                          className="mono"
                          style={{
                            fontSize: '0.62rem',
                            color: source.subreddits?.length ? 'var(--health-ok)' : undefined,
                          }}
                        >
                          {source.subreddits?.length
                            ? `${source.subreddits.length} subreddit${source.subreddits.length === 1 ? '' : 's'}`
                            : 'no subreddits'}
                        </span>
                        <span className="spacer" />
                        <button disabled={busy === source.name} onClick={() => openConfig(source)}>
                          {expanded === source.name
                            ? 'Cancel'
                            : source.subreddits?.length
                              ? 'Edit subreddits'
                              : 'Add subreddits'}
                        </button>
                      </div>

                      {expanded === source.name ? (
                        <div style={{ marginTop: '0.4rem' }}>
                          <label style={{ display: 'block' }}>
                            Subreddits (one per line or comma-separated)
                            <textarea
                              value={subsDraft}
                              onChange={e => setSubsDraft(e.target.value)}
                              placeholder={'netsec\nr/cybersecurity\nhttps://www.reddit.com/r/a+b/new/.rss'}
                              rows={4}
                              style={{ width: '100%' }}
                            />
                          </label>
                          <button
                            className="primary"
                            disabled={busy === source.name || !subsDraft.trim()}
                            onClick={() => saveSubs(source)}
                            style={{ marginTop: '0.3rem' }}
                          >
                            Save subreddits
                          </button>
                        </div>
                      ) : null}
                    </>
                  ) : null}

                  {source.isBrowser ? (
                    <div className="row" style={{ marginTop: '0.3rem', gap: '0.3rem' }}>
                      <button
                        disabled={busy === source.name || source.credsEnvLocked}
                        onClick={() => openConfig(source)}
                      >
                        {source.credsEnvLocked
                          ? 'Pinned by env'
                          : expanded === source.name
                            ? 'Cancel'
                            : source.hasCredentials
                              ? 'Replace credentials'
                              : 'Set credentials'}
                      </button>
                      {source.hasCredentials && !source.credsEnvLocked ? (
                        <button disabled={busy === source.name} onClick={() => clearCredentials(source)}>
                          Clear
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {source.isBrowser && expanded === source.name && !source.credsEnvLocked ? (
                    <div style={{ marginTop: '0.4rem' }}>
                      <form onSubmit={e => saveCredentials(source, e)}>
                        <label style={{ display: 'block' }}>
                          Forum username
                          <input
                            {...identifierProps}
                            value={userDraft}
                            onChange={e => setUserDraft(e.target.value)}
                            placeholder="your own forum account"
                            style={{ width: '100%' }}
                          />
                        </label>
                        <label style={{ display: 'block', marginTop: '0.3rem' }}>
                          Forum password
                          <input
                            {...identifierProps}
                            type="password"
                            value={passDraft}
                            onChange={e => setPassDraft(e.target.value)}
                            placeholder="stored encrypted, never shown"
                            style={{ width: '100%' }}
                          />
                        </label>
                        <button
                          className="primary"
                          type="submit"
                          disabled={busy === source.name || !userDraft.trim() || !passDraft}
                          style={{ marginTop: '0.4rem' }}
                        >
                          Save credentials
                        </button>
                      </form>

                      {source.name === 'playwright' ? (
                        <div style={{ marginTop: '0.5rem' }}>
                          <label style={{ display: 'block' }}>
                            Login/search recipe (JSON)
                            <textarea
                              value={recipeDraft}
                              onChange={e => setRecipeDraft(e.target.value)}
                              placeholder='{"loginUrl":"...","usernameSelector":"...","passwordSelector":"...","submitSelector":"...","loggedInSelector":"...","searchUrlTemplate":"https://f/s?q={asset}","resultSelector":"..."}'
                              rows={6}
                              style={{ width: '100%' }}
                            />
                          </label>
                          <button
                            disabled={busy === source.name || !recipeDraft.trim()}
                            onClick={() => saveRecipe(source)}
                            style={{ marginTop: '0.3rem' }}
                          >
                            Save recipe
                          </button>
                        </div>
                      ) : null}

                      <details style={{ marginTop: '0.5rem' }}>
                        <summary className="muted">Session state (optional — for a forum behind a bot wall)</summary>
                        <label style={{ display: 'block', marginTop: '0.3rem' }}>
                          Playwright storageState (JSON)
                          <textarea
                            value={sessionDraft}
                            onChange={e => setSessionDraft(e.target.value)}
                            placeholder="exported storageState cookies"
                            rows={4}
                            style={{ width: '100%' }}
                          />
                        </label>
                        <button
                          disabled={busy === source.name || !sessionDraft.trim()}
                          onClick={() => saveSession(source)}
                          style={{ marginTop: '0.3rem' }}
                        >
                          Save session
                        </button>
                      </details>
                    </div>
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

/** The badge each run state wears, in the same colours as the feed health badges. */
const RUN_HEALTH: Record<BreachSourceRun['state'], string> = { ok: 'OK', EMPTY: 'EMPTY', failed: 'ERROR' };

/**
 * How the source's last collection run ended. EMPTY (answered with nothing) and
 * failed (never answered, with the reason) are kept apart, so a silent source
 * never reads as a healthy one.
 */
function LastRun({ run }: { run: BreachSourceRun | null }) {
  if (!run) {
    return (
      <p className="muted" style={{ marginTop: '0.3rem', fontSize: '0.62rem' }}>
        never run
      </p>
    );
  }
  return (
    <div style={{ marginTop: '0.3rem' }}>
      <div className="row" style={{ gap: '0.4rem' }}>
        <span className="badge" data-health={RUN_HEALTH[run.state]}>
          {run.state}
        </span>
        <span className="mono" style={{ fontSize: '0.62rem' }}>
          {run.state === 'ok' ? `${run.items} item${run.items === 1 ? '' : 's'} · ` : ''}
          last run {relativeTime(run.ranAt)}
        </span>
      </div>
      {run.state === 'failed' && run.error ? (
        <p className="muted" style={{ marginTop: '0.2rem', color: 'var(--health-error)' }}>
          {run.error}
        </p>
      ) : null}
    </div>
  );
}
