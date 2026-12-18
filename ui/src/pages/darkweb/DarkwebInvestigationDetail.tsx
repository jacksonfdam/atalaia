import { Fragment, useState, type FormEvent } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { api } from '../../api/client';
import { Window, Body, Loading, Notice, Empty, StatusBadge, relativeTime, TableScroll } from '../../components/ui';
import type { Investigation, SettingsPayload } from '../../types';
import { DarkwebTabs } from './DarkwebTabs';
import { PageHead } from '../../components/monitor';
import { ReportMarkdown } from './ReportMarkdown';
import { PreviewPanel, useResultPreview } from './resultPreview';
import { CopyText, STATUS_TEXT, isRunning, usePoll } from './investigationShared';

/**
 * One investigation: its progress, the report, pivot queries that start a new
 * run, the result list, and follow-up questions answered from the report.
 */
export function DarkwebInvestigationDetail({ onAuthLost }: { onAuthLost: () => void }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const detail = useApi<{ investigation: Investigation }>(id ? `/darkweb/investigations/${id}` : null, onAuthLost);
  const row = detail.data?.investigation;
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const settings = useApi<SettingsPayload>('/settings', onAuthLost);
  const previewOn = settings.data?.settings.find(item => item.key === 'darkweb.previewEnabled')?.value === true;
  const { preview, toggle: togglePreview } = useResultPreview(id);

  usePoll(Boolean(row && isRunning(row.status)), detail.reload);

  // A pivot is a new query with the same focus; running again repeats this
  // investigation as it was asked, instructions included, for when it stopped
  // early (Tor down, no model) and the cause has been fixed.
  async function pivot(query: string, customInstructions?: string | null) {
    if (!row) return;
    setBusy(true);
    try {
      const started = await api.post<{ id: number }>('/darkweb/investigations', {
        query,
        preset: row.preset,
        ...(customInstructions ? { customInstructions } : {}),
      });
      navigate(`/darkweb/investigations/${started.id}`);
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function ask(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api.post(`/darkweb/investigations/${id}/followup`, { question });
      setQuestion('');
      await detail.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm('Delete this investigation? It disappears from the list.')) return;
    try {
      await api.del(`/darkweb/investigations/${id}`);
      navigate('/darkweb/investigations');
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    }
  }

  if (!row) {
    return (
      <>
        <DarkwebTabs />
        <Window title="DARKWEB.INVESTIGATION">
          <Body>
            {detail.error ? <Notice kind="error">{detail.error}</Notice> : <Loading what="investigation" />}
            <Link to="/darkweb/investigations">Back to investigations</Link>
          </Body>
        </Window>
      </>
    );
  }

  const answered = row.engine_stats.filter(e => e.status === 'ok').length;

  return (
    <>
      <PageHead
        crumbs={
          <>
            <Link to="/darkweb/investigations">Investigations</Link> / #{row.id}
          </>
        }
        title={row.query}
        meta={
          <>
            <StatusBadge status={row.status} />
            <span className="muted" style={{ fontSize: '0.72rem' }}>
              {STATUS_TEXT[row.status]}
              {row.error ? ` (${row.error})` : ''}
            </span>
          </>
        }
        actions={
          <>
            <div className="row">
              {isRunning(row.status) ? null : (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => pivot(row.query, row.custom_instructions)}
                  title="Start a new investigation with the same query, focus and instructions"
                >
                  Run again
                </button>
              )}
              <button type="button" onClick={remove}>
                Delete
              </button>
            </div>
            <span className="muted" style={{ fontSize: '0.64rem' }}>
              Investigations run on demand and never alert.
            </span>
          </>
        }
      />

      <DarkwebTabs />

      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}

      <div className="split">
        <div className="stack">
          {isRunning(row.status) ? (
            <Window title="REPORT" accent="var(--violet)">
              <Body>
                <Loading what="report" />
              </Body>
            </Window>
          ) : null}

          {row.report_md ? (
            <Window title="REPORT" accent="var(--violet)">
              <Body>
                <ReportMarkdown source={row.report_md} />
                <p className="muted" style={{ fontSize: '0.68rem' }}>
                  Written by a model from untrusted pages. Every claim should cite its source; check it there before
                  acting.
                </p>
              </Body>
            </Window>
          ) : null}

          <Window
            title="EVIDENCE.LST"
            note={`${row.results.length} found, ${row.selected.length} read`}
            accent="var(--orange)"
          >
            {row.results.length === 0 ? (
              <Body>
                <Empty>No results.</Empty>
              </Body>
            ) : (
              <Body flush>
                <TableScroll label="Results">
                  <table>
                    <thead>
                      <tr>
                        <th>Result</th>
                        <th>Address</th>
                        <th>Engine</th>
                        {previewOn ? <th /> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {row.results.map(r => (
                        <Fragment key={r.url}>
                          <tr>
                            <td>
                              {r.title}
                              {row.selected.some(s => s.url === r.url) ? <span className="muted"> · read</span> : null}
                              {r.hostLabel ? <span className="muted"> · {r.hostLabel}</span> : null}
                              {r.snippet ? <div className="muted mono" style={{ fontSize: '0.64rem' }}>{r.snippet}</div> : null}
                            </td>
                            <td>
                              <CopyText text={r.url} />
                            </td>
                            <td className="tight">{r.engine}</td>
                            {previewOn ? (
                              <td className="tight">
                                <button
                                  type="button"
                                  onClick={() => togglePreview(r.url)}
                                  aria-expanded={preview?.url === r.url}
                                >
                                  {preview?.url === r.url ? 'Close' : 'Preview'}
                                </button>
                              </td>
                            ) : null}
                          </tr>
                          {previewOn && preview?.url === r.url ? (
                            <tr>
                              <td colSpan={4}>
                                <PreviewPanel preview={preview} />
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              </Body>
            )}
            <Body>
              <p className="muted" style={{ fontSize: '0.66rem', margin: 0 }}>
                Snippets are masked by the engine and by Atalaia. A preview is read over Tor when asked, masked, and not
                stored.
              </p>
            </Body>
          </Window>

          {row.status === 'ok' ? (
            <Window title="FOLLOW-UP" accent="var(--cyan)">
              <Body>
                {row.followups.map((f, i) => (
                  <div key={i} style={{ marginBottom: '0.75rem' }}>
                    <strong>{f.question}</strong>
                    <ReportMarkdown source={f.answer} />
                  </div>
                ))}
                <form onSubmit={ask} className="row" style={{ gap: '0.4rem' }}>
                  <input
                    type="text"
                    value={question}
                    onChange={e => setQuestion(e.target.value)}
                    placeholder="Ask about this report"
                    maxLength={1000}
                    aria-label="Follow-up question"
                    style={{ flex: 1 }}
                  />
                  <button type="submit" disabled={busy || !question.trim()}>
                    Ask
                  </button>
                </form>
                <p className="muted" style={{ fontSize: '0.68rem' }}>Answered from the report and result list only.</p>
              </Body>
            </Window>
          ) : null}
        </div>

        <div className="stack">
          <Window title="INVESTIGATION.DAT" note={row.preset} accent="var(--violet)">
            <Body>
              <dl className="kv compact">
                <dt>Query</dt>
                <dd className="mono">{row.query}</dd>
                {row.refined_query && row.refined_query !== row.query ? (
                  <>
                    <dt>Searched as</dt>
                    <dd className="mono">{row.refined_query}</dd>
                  </>
                ) : null}
                <dt>Preset</dt>
                <dd>{row.preset}</dd>
                <dt>Engines</dt>
                <dd>{row.engine_stats.length ? `${answered} of ${row.engine_stats.length} returned results` : '—'}</dd>
                <dt>Model</dt>
                <dd className="mono">{row.model ?? '—'}</dd>
                <dt>Started</dt>
                <dd>{relativeTime(row.created_at)}</dd>
                <dt>Finished</dt>
                <dd>{row.finished_at ? relativeTime(row.finished_at) : '—'}</dd>
                {row.custom_instructions ? (
                  <>
                    <dt>Instructions</dt>
                    <dd>{row.custom_instructions}</dd>
                  </>
                ) : null}
              </dl>
            </Body>
          </Window>

          {row.pivots.length ? (
            <Window title="PIVOTS" accent="var(--lime)">
              <Body>
                <p className="muted" style={{ fontSize: '0.68rem', marginTop: 0 }}>
                  Each starts a new investigation with the same focus.
                </p>
                <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
                  {row.pivots.map(p => (
                    <button key={p} type="button" className="chip" disabled={busy} onClick={() => pivot(p)}>
                      {p}
                    </button>
                  ))}
                </div>
              </Body>
            </Window>
          ) : null}
        </div>
      </div>
    </>
  );
}

export default DarkwebInvestigationDetail;
