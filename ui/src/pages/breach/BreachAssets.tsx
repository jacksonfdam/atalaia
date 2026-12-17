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
import { RECON_TERM_KINDS, type AssetKind, type MonitoredAsset } from '../../types';
import { BreachTabs } from './BreachTabs';

const KINDS: { value: AssetKind; label: string; hint: string }[] = [
  { value: 'DOMAIN', label: 'Domain', hint: 'acme.com — matches it and its subdomains' },
  { value: 'EMAIL', label: 'Email', hint: 'one exact address' },
  { value: 'EMAIL_PATTERN', label: 'Email pattern', hint: 'every address at a domain, e.g. *@acme.com' },
  { value: 'IP_ADDRESS', label: 'IP address', hint: 'an IPv4 or IPv6 address, e.g. 192.168.1.1 — matched exactly' },
  { value: 'USERNAME', label: 'Username', hint: 'a handle used on forums / services' },
  { value: 'KEYWORD', label: 'Keyword', hint: 'a project name or internal codename' },
  { value: 'HASH', label: 'Hash', hint: 'a password hash to spot in a dump' },
  { value: 'TECHNOLOGY', label: 'Technology', hint: 'a vendor or service you depend on, e.g. stripe — matched in public breach disclosures' },
];

/**
 * Monitored assets: the operator's own domains, addresses, handles and terms
 * matched against breach data. Add, relabel, disable and remove. Soft-deleted
 * on the API, so a removed asset can be re-added later without a duplicate.
 */
export function BreachAssets({ onAuthLost }: { onAuthLost: () => void }) {
  const list = useApi<{ assets: MonitoredAsset[] }>('/breach-monitor/assets', onAuthLost);
  const [form, setForm] = useState<{
    kind: AssetKind;
    value: string;
    pattern: string;
    label: string;
    reconEnabled: boolean;
    thirdParty: boolean;
  }>({
    kind: 'DOMAIN',
    value: '',
    pattern: '',
    label: '',
    reconEnabled: false,
    thirdParty: false,
  });
  // New keywords are searched in recon by default; emails and usernames name
  // people, so they stay off until the operator chooses.
  const reconDefault = (kind: AssetKind) => kind === 'KEYWORD';
  const [bulkRecon, setBulkRecon] = useState(false);
  const [bulkThirdParty, setBulkThirdParty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [showBulk, setShowBulk] = useState(false);
  const [bulkKind, setBulkKind] = useState<AssetKind | 'AUTO'>('AUTO');
  const [bulkText, setBulkText] = useState('');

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
      if (RECON_TERM_KINDS.includes(form.kind)) body.reconEnabled = form.reconEnabled;
      if (form.kind === 'DOMAIN' && form.thirdParty) body.ownership = 'third_party';
      const asset = await api.post<MonitoredAsset>('/breach-monitor/assets', body);
      setForm({ ...form, value: '', pattern: '', label: '' });
      return `Added ${asset.kind} ${asset.value}`;
    });
  }

  async function bulkImport() {
    await run(async () => {
      const body: Record<string, unknown> = { text: bulkText, reconEnabled: bulkRecon };
      if (bulkThirdParty) body.ownership = 'third_party';
      if (bulkKind !== 'AUTO') body.kind = bulkKind;
      const res = await api.post<{
        total: number;
        created: MonitoredAsset[];
        duplicates: string[];
        failed: { value: string; error: string }[];
      }>('/breach-monitor/assets/bulk', body);
      setBulkText('');
      const parts = [`Added ${res.created.length} of ${res.total}`];
      if (res.duplicates.length) parts.push(`${res.duplicates.length} already monitored`);
      if (res.failed.length) parts.push(`${res.failed.length} invalid`);
      return parts.join(', ');
    });
  }

  async function toggle(asset: MonitoredAsset) {
    await run(async () => {
      await api.patch(`/breach-monitor/assets/${asset.id}`, { enabled: !asset.enabled });
      return `${asset.value} ${asset.enabled ? 'disabled' : 'enabled'}`;
    });
  }

  async function toggleRecon(asset: MonitoredAsset) {
    await run(async () => {
      await api.patch(`/breach-monitor/assets/${asset.id}`, { reconEnabled: !asset.reconEnabled });
      return `${asset.value} ${asset.reconEnabled ? 'no longer' : 'now'} searched in recon`;
    });
  }

  async function toggleOwnership(asset: MonitoredAsset) {
    const next = asset.ownership === 'third_party' ? 'owned' : 'third_party';
    await run(async () => {
      await api.patch(`/breach-monitor/assets/${asset.id}`, { ownership: next });
      return `${asset.value} is now ${next === 'owned' ? 'your own domain' : 'a third-party domain'}`;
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
                onChange={e => {
                  const kind = e.target.value as AssetKind;
                  setForm({ ...form, kind, reconEnabled: reconDefault(kind) });
                }}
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
            {RECON_TERM_KINDS.includes(form.kind) ? (
              <label title="Search this term on leak sites and inside your domains during recon scans">
                <input
                  type="checkbox"
                  checked={form.reconEnabled}
                  onChange={e => setForm({ ...form, reconEnabled: e.target.checked })}
                />{' '}
                Search in recon
              </label>
            ) : null}
            {form.kind === 'DOMAIN' ? (
              <label title="A supplier's or partner's domain: watched in breach and dark-web sources, never searched by recon">
                <input
                  type="checkbox"
                  checked={form.thirdParty}
                  onChange={e => setForm({ ...form, thirdParty: e.target.checked })}
                />{' '}
                Third party
              </label>
            ) : null}
            <button className="primary" type="submit" disabled={busy}>
              Add asset
            </button>
          </form>
          {selectedHint ? <p className="muted mono" style={{ fontSize: '0.68rem' }}>{selectedHint}</p> : null}

          <div className="row" style={{ marginTop: '0.4rem' }}>
            <button type="button" onClick={() => setShowBulk(v => !v)}>
              {showBulk ? 'Hide bulk import' : 'Bulk import'}
            </button>
          </div>

          {showBulk ? (
            <div style={{ marginTop: '0.6rem' }}>
              <label style={{ display: 'block', marginBottom: '0.4rem' }}>
                Kind
                <select
                  value={bulkKind}
                  onChange={e => setBulkKind(e.target.value as AssetKind | 'AUTO')}
                  style={{ marginLeft: '0.4rem' }}
                >
                  <option value="AUTO">Auto-detect (email / domain / IP)</option>
                  {KINDS.map(k => (
                    <option key={k.value} value={k.value}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </label>
              <textarea
                {...identifierProps}
                value={bulkText}
                onChange={e => setBulkText(e.target.value)}
                placeholder={'acme.com\nceo@acme.com\n*@acme.com\n— one per line, or comma / semicolon separated'}
                rows={6}
                style={{ width: '100%', resize: 'vertical' }}
              />
              <p className="muted mono" style={{ fontSize: '0.68rem' }}>
                Paste a list — one value per line, or comma/semicolon separated. Auto-detect reads
                email, email pattern, IP and domain from each value; pick a kind to force all to it.
                Duplicates already monitored are skipped.
              </p>
              <label style={{ display: 'block', marginBottom: '0.4rem' }}>
                <input type="checkbox" checked={bulkRecon} onChange={e => setBulkRecon(e.target.checked)} /> Search the
                keywords, emails and usernames in this list in recon (sent to your search provider)
              </label>
              <label style={{ display: 'block', marginBottom: '0.4rem' }}>
                <input type="checkbox" checked={bulkThirdParty} onChange={e => setBulkThirdParty(e.target.checked)} /> The
                domains in this list belong to a third party (a supplier or partner): never searched by recon
              </label>
              <div className="row">
                <button className="primary" type="button" disabled={busy || !bulkText.trim()} onClick={bulkImport}>
                  Import list
                </button>
              </div>
            </div>
          ) : null}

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
                    <th>Recon</th>
                    <th>Updated</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.assets.map(asset => (
                    <tr key={asset.id} style={{ opacity: asset.enabled ? 1 : 0.6 }}>
                      <td className="tight mono">
                        {asset.kind}
                        {asset.kind === 'DOMAIN' && asset.ownership === 'third_party' ? (
                          <span className="muted"> · third party</span>
                        ) : null}
                      </td>
                      <td className="mono">{asset.value}</td>
                      <td className="tight">{asset.label ?? <span className="muted">—</span>}</td>
                      <td className="tight">{asset.enabled ? 'enabled' : 'disabled'}</td>
                      <td className="tight">
                        {asset.kind === 'DOMAIN' ? (
                          <span className="muted">{asset.ownership === 'third_party' ? 'never' : 'always'}</span>
                        ) : RECON_TERM_KINDS.includes(asset.kind) ? (
                          <button disabled={busy} onClick={() => toggleRecon(asset)}>
                            {asset.reconEnabled ? 'On' : 'Off'}
                          </button>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="tight">{relativeTime(asset.updatedAt)}</td>
                      <td className="tight">
                        <div className="row" style={{ gap: '0.3rem' }}>
                          {asset.kind === 'DOMAIN' ? (
                            <button disabled={busy} onClick={() => toggleOwnership(asset)}>
                              {asset.ownership === 'third_party' ? 'Mark owned' : 'Mark third party'}
                            </button>
                          ) : null}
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
