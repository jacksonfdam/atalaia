import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { api } from '../../api/client';
import { Window, Body, Loading, Notice, Empty, StatusBadge, relativeTime, TableScroll } from '../../components/ui';
import type { InvestigationPreset, InvestigationSummary } from '../../types';
import { DarkwebHead, DarkwebTabs } from './DarkwebTabs';
import { STATUS_TEXT, isRunning, usePoll } from './investigationShared';

/**
 * Start a dark-web investigation and list the past ones. The run happens in
 * the worker; this page queues it and follows it.
 */
export function DarkwebInvestigations({ onAuthLost }: { onAuthLost: () => void }) {
  const presets = useApi<{ presets: InvestigationPreset[] }>('/darkweb/presets', onAuthLost);
  const list = useApi<{ investigations: InvestigationSummary[] }>('/darkweb/investigations', onAuthLost);
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [preset, setPreset] = useState('threat_intel');
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  usePoll(Boolean(list.data?.investigations.some(i => isRunning(i.status))), list.reload);

  async function start(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { id } = await api.post<{ id: number }>('/darkweb/investigations', {
        query,
        preset,
        ...(instructions.trim() ? { customInstructions: instructions.trim() } : {}),
      });
      navigate(`/darkweb/investigations/${id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (presets.error) {
    return (
      <>
        <DarkwebHead />
      <DarkwebTabs />
        <Window title="DARKWEB.INVESTIGATIONS">
          <Body>
            <Notice kind="warn">
              Investigations are off. Set <code>DARKWEB_INVESTIGATIONS_ENABLED=true</code> (or turn them on in
              Settings) to search the dark web on demand. The query and the pages read are sent to the configured
              model provider.
            </Notice>
          </Body>
        </Window>
      </>
    );
  }

  const chosen = presets.data?.presets.find(p => p.id === preset);

  return (
    <>
      <DarkwebHead />
      <DarkwebTabs />
      <Window title="DARKWEB.INVESTIGATE">
        <Body>
          <form onSubmit={start} style={{ display: 'grid', gap: '0.5rem' }}>
            <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
              <input
                type="text"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder='e.g. "acme.com employee credentials"'
                maxLength={500}
                aria-label="Query"
                style={{ flex: '1 1 20rem' }}
                required
              />
              <select value={preset} onChange={e => setPreset(e.target.value)} aria-label="Preset">
                {(presets.data?.presets ?? []).map(p => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <button type="submit" disabled={busy || !query.trim()}>
                Investigate
              </button>
            </div>
            {chosen ? <p className="muted" style={{ fontSize: '0.72rem' }}>{chosen.description}</p> : null}
            <textarea
              value={instructions}
              onChange={e => setInstructions(e.target.value)}
              placeholder="Extra instructions for the report (optional)"
              maxLength={2000}
              rows={2}
              aria-label="Extra instructions"
            />
          </form>
          <p className="muted" style={{ fontSize: '0.68rem' }}>
            Searches onion engines over Tor, lets the configured model choose and read up to ten pages, and writes a
            report grounded in them. The query and the pages read go to the model provider; the pages themselves are
            not stored.
          </p>
          {error ? <Notice kind="error">{error}</Notice> : null}
        </Body>
      </Window>

      <Window title="DARKWEB.INVESTIGATIONS" note={list.data ? `${list.data.investigations.length} shown` : undefined}>
        <Body>
          {list.error ? <Notice kind="error">{list.error}</Notice> : null}
          {list.loading && !list.data ? <Loading what="investigations" /> : null}
          {list.data && list.data.investigations.length === 0 ? <Empty>No investigations yet.</Empty> : null}
        </Body>
        {list.data && list.data.investigations.length > 0 ? (
          <Body flush>
            <TableScroll label="Investigations">
              <table>
                <thead>
                  <tr>
                    <th>Query</th>
                    <th>Preset</th>
                    <th>Status</th>
                    <th>Results</th>
                    <th>Started</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.investigations.map(row => (
                    <tr key={row.id}>
                      <td>
                        <Link to={`/darkweb/investigations/${row.id}`}>{row.query}</Link>
                      </td>
                      <td className="tight">{row.preset}</td>
                      <td className="tight" title={STATUS_TEXT[row.status]}>
                        <StatusBadge status={row.status} />
                      </td>
                      <td className="tight">{row.result_count}</td>
                      <td className="tight">{relativeTime(row.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </Body>
        ) : null}
      </Window>
    </>
  );
}

export default DarkwebInvestigations;
