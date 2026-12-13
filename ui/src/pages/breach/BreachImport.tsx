import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import {
  Window,
  Body,
  Notice,
  Empty,
  SeverityBadge,
  TableScroll,
  identifierProps,
} from '../../components/ui';
import type { BreachImportResult } from '../../types';
import { BreachTabs } from './BreachTabs';

/**
 * Manual import: you drive, you submit a page. Paste the content of a breach
 * dump or listing and the source URL it came from; the API matches it against
 * the enabled assets and raises incidents. No crawling, no credential pools —
 * the operator brings the data.
 */
export function BreachImport() {
  const [sourceUrl, setSourceUrl] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BreachImportResult | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const body: Record<string, unknown> = { content };
      if (sourceUrl.trim()) body.sourceUrl = sourceUrl.trim();
      const res = await api.post<BreachImportResult>('/breach-monitor/import', body);
      setResult(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <BreachTabs />

      <Window title="MANUAL_IMPORT.IN" accent="var(--accent-tertiary)">
        <Body>
          <p className="muted" style={{ marginBottom: '0.5rem' }}>
            Paste a dump or a listing you obtained yourself. Atalaia matches it against your enabled
            assets — it never fetches anything on its own.
          </p>

          <form onSubmit={submit}>
            <label style={{ display: 'block', marginBottom: '0.4rem' }}>
              Source URL (optional)
              <input
                {...identifierProps}
                value={sourceUrl}
                onChange={e => setSourceUrl(e.target.value)}
                placeholder="https://… where this came from"
                style={{ width: '100%' }}
              />
            </label>
            <label style={{ display: 'block' }}>
              Content / dump
              <textarea
                {...identifierProps}
                value={content}
                onChange={e => setContent(e.target.value)}
                required
                rows={12}
                placeholder="paste the breach content here"
                style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '0.72rem' }}
              />
            </label>
            <button className="primary" type="submit" disabled={busy || !content.trim()} style={{ marginTop: '0.4rem' }}>
              {busy ? 'Importing…' : 'Import'}
            </button>
          </form>

          {error ? <Notice kind="error">{error}</Notice> : null}

          {result ? (
            <Notice kind="ok">
              Parsed {result.items} item{result.items === 1 ? '' : 's'} · {result.findings.length} finding
              {result.findings.length === 1 ? '' : 's'} · {result.incidents.length} incident
              {result.incidents.length === 1 ? '' : 's'}.
            </Notice>
          ) : null}
        </Body>
      </Window>

      {result ? (
        <Window title="IMPORT_RESULT.OUT" accent="var(--severity-high)">
          <Body flush>
            {result.incidents.length === 0 && result.findings.length === 0 ? (
              <Body>
                <Empty>No match against your assets. Nothing was raised.</Empty>
              </Body>
            ) : null}

            {result.incidents.length > 0 ? (
              <TableScroll label="Raised incidents">
                <table>
                  <thead>
                    <tr>
                      <th>Incident</th>
                      <th>Severity</th>
                      <th>Records</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.incidents.map(incident => (
                      <tr key={incident.id}>
                        <td>
                          <Link to={`/breach/incidents/${incident.id}`}>{incident.title}</Link>
                        </td>
                        <td className="tight">
                          <SeverityBadge severity={incident.severity} />
                        </td>
                        <td className="tight">{incident.recordCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            ) : null}

            {result.findings.length > 0 ? (
              <TableScroll label="Findings" style={{ marginTop: '0.4rem' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Asset</th>
                      <th>Verdict</th>
                      <th>Evidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.findings.map(finding => (
                      <tr key={finding.id}>
                        <td className="mono">
                          {finding.assetKind} {finding.assetValue}
                        </td>
                        <td className="tight mono">{finding.verdict}</td>
                        <td className="mono">{finding.evidenceHint ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            ) : null}
          </Body>
        </Window>
      ) : null}
    </>
  );
}
