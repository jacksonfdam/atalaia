import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import {
  Window,
  Body,
  Loading,
  Notice,
  Empty,
  TableScroll,
  relativeTime,
  identifierProps,
} from '../../components/ui';
import type { AssetKind, MonitoredAsset } from '../../types';
import { BreachTabs } from './BreachTabs';

const KINDS: { value: AssetKind; label: string; hint: string }[] = [
  { value: 'DOMAIN', label: 'Domain', hint: 'acme.com — matches it and its subdomains' },
  { value: 'EMAIL', label: 'Email', hint: 'one exact address' },
  { value: 'EMAIL_PATTERN', label: 'Email pattern', hint: 'every address at a domain, e.g. *@acme.com' },
  { value: 'IP_ADDRESS', label: 'IP address', hint: 'an IPv4 or IPv6 address, e.g. 192.168.1.1 — matched exactly' },
  { value: 'USERNAME', label: 'Username', hint: 'a handle used on forums / services' },
  { value: 'KEYWORD', label: 'Keyword', hint: 'a project name or internal codename' },
  { value: 'HASH', label: 'Hash', hint: 'a password hash to spot in a dump' },
];

/**
 * Monitored assets: the operator's own domains, addresses, handles and terms
 * matched against breach data. Add, relabel, disable and remove. Soft-deleted
 * on the API, so a removed asset can be re-added later without a duplicate.
 */
export function BreachAssets({ onAuthLost }: { onAuthLost: () => void }) {
  const list = useApi<{ assets: MonitoredAsset[] }>('/breach-monitor/assets', onAuthLost);
  const [form, setForm] = useState<{ kind: AssetKind; value: string; pattern: string; label: string }>({
    kind: 'DOMAIN',
    value: '',
    pattern: '',
    label: '',
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ kind: 'ok', text: await action() });
      list.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function addAsset(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      const body: Record<string, unknown> = { kind: form.kind, value: form.value.trim() };
      if (form.pattern.trim()) body.pattern = form.pattern.trim();
      if (form.label.trim()) body.label = form.label.trim();
      const asset = await api.post<MonitoredAsset>('/breach-monitor/assets', body);
      setForm({ kind: form.kind, value: '', pattern: '', label: '' });
      return `Added ${asset.kind} ${asset.value}`;
    });
  }

  async function toggle(asset: MonitoredAsset) {
    await run(async () => {
      await api.patch(`/breach-monitor/assets/${asset.id}`, { enabled: !asset.enabled });
      return `${asset.value} ${asset.enabled ? 'disabled' : 'enabled'}`;
    });
  }

  async function relabel(asset: MonitoredAsset) {
    const next = window.prompt(`Label for ${asset.value}`, asset.label ?? '');
    if (next === null) return;
    await run(async () => {
      await api.patch(`/breach-monitor/assets/${asset.id}`, { label: next });
      return `Relabelled ${asset.value}`;
    });
  }

  async function remove(asset: MonitoredAsset) {
    if (!window.confirm(`Stop monitoring ${asset.kind} ${asset.value}?`)) return;
    await run(async () => {
      await api.del(`/breach-monitor/assets/${asset.id}`);
      return `Removed ${asset.value}`;
    });
  }

  const selectedHint = KINDS.find(k => k.value === form.kind)?.hint;

  return (
    <>
      <BreachTabs />

      <Window
        title="MONITORED_ASSETS.CFG"
        note={list.data ? `${list.data.assets.length} assets` : undefined}
        accent="var(--accent-secondary)"
      >
        <Body>
          <p className="muted" style={{ marginBottom: '0.5rem' }}>
            The identities Atalaia watches breach data for. Nothing here is a secret — a hash is
            stored to match, never to reveal.
          </p>

          <form className="toolbar" onSubmit={addAsset}>
            <label>
              Kind
              <select
                value={form.kind}
                onChange={e => setForm({ ...form, kind: e.target.value as AssetKind })}
              >
                {KINDS.map(k => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Value
              <input
                {...identifierProps}
                value={form.value}
                onChange={e => setForm({ ...form, value: e.target.value })}
                placeholder={
                  form.kind === 'EMAIL_PATTERN'
                    ? '*@acme.com'
                    : form.kind === 'IP_ADDRESS'
                      ? '192.168.1.1'
                      : 'acme.com'
                }
                required
                size={22}
              />
            </label>
            <label>
              Label
              <input
                value={form.label}
                onChange={e => setForm({ ...form, label: e.target.value })}
                placeholder="optional"
                size={14}
              />
            </label>
            <button className="primary" type="submit" disabled={busy}>
              Add asset
            </button>
          </form>
          {selectedHint ? <p className="muted mono" style={{ fontSize: '0.68rem' }}>{selectedHint}</p> : null}

          {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.loading && !list.data ? <Loading what="assets" /> : null}

          {list.data && list.data.assets.length === 0 ? (
            <Empty>No assets yet. Add a domain or address to start matching breach data.</Empty>
          ) : null}

          {list.data && list.data.assets.length > 0 ? (
            <TableScroll label="Monitored assets">
              <table>
                <thead>
                  <tr>
                    <th>Kind</th>
                    <th>Value</th>
                    <th>Label</th>
                    <th>State</th>
                    <th>Updated</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.assets.map(asset => (
                    <tr key={asset.id} style={{ opacity: asset.enabled ? 1 : 0.6 }}>
                      <td className="tight mono">{asset.kind}</td>
                      <td className="mono">{asset.value}</td>
                      <td className="tight">{asset.label ?? <span className="muted">—</span>}</td>
                      <td className="tight">{asset.enabled ? 'enabled' : 'disabled'}</td>
                      <td className="tight">{relativeTime(asset.updatedAt)}</td>
                      <td className="tight">
                        <div className="row" style={{ gap: '0.3rem' }}>
                          <button disabled={busy} onClick={() => toggle(asset)}>
                            {asset.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button disabled={busy} onClick={() => relabel(asset)}>
                            Label
                          </button>
                          <button disabled={busy} onClick={() => remove(asset)}>
                            Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          ) : null}
        </Body>
      </Window>
    </>
  );
}
