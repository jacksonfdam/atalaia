import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { scopedSearch, useAssetScope } from '../hooks/assetScope';
import { PageHead } from '../components/monitor';
import { Body, Empty, Loading, Notice, SeverityBadge, StatusBadge, TableScroll, Window, relativeTime } from '../components/ui';
import type { SearchResponse } from '../types';

const SECTION_LABEL: Record<SearchResponse['searched'][number], string> = {
  assets: 'Assets',
  incidents: 'Incidents',
  reconFindings: 'Recon findings',
  investigations: 'Investigations',
};

/** Where an incident opens: dark-web mentions and ransomware listings have their own alert page. */
export function incidentHref(id: number, kind: string | null): string {
  return kind === 'darkweb' || kind === 'ransomware' ? `/darkweb/alerts/${id}` : `/breach/incidents/${id}`;
}

/**
 * The top bar's results: every monitor at once. Only what the console already
 * shows is searched (names, URLs, masked hints, queries) — never encrypted
 * evidence — and a section whose monitor is off says so instead of claiming
 * there is nothing.
 */
export function Search({ onAuthLost }: { onAuthLost: () => void }) {
  const [params] = useSearchParams();
  const [assetId] = useAssetScope();
  const q = (params.get('q') ?? '').trim();
  const path = q.length >= 2 ? `/search?q=${encodeURIComponent(q)}&limit=25${assetId !== null ? `&assetId=${assetId}` : ''}` : null;
  const result = useApi<SearchResponse>(path, onAuthLost);

  const head = (meta?: ReactNode) => (
    <PageHead
      title="Search"
      subtitle={q ? <>Results for <span className="mono">“{q}”</span>{assetId !== null ? ' in the selected asset' : ''}</> : 'Type at least two characters in the search box.'}
      meta={meta}
    />
  );

  if (!path) return head();
  if (result.loading && !result.data) return <>{head()}<Loading what="results" /></>;
  if (result.error) return <>{head()}<Notice kind="error">{result.error}</Notice></>;
  const data = result.data;
  if (!data) return head();

  const all = (Object.keys(SECTION_LABEL) as Array<keyof typeof SECTION_LABEL>);
  const skipped = all.filter(name => !data.searched.includes(name));
  const total = data.searched.reduce((sum, name) => sum + (data.results[name]?.length ?? 0), 0);

  const section = (name: keyof typeof SECTION_LABEL, rows: ReactNode[] | undefined, columns: string[]) =>
    data.searched.includes(name) ? (
      <Window title={`${SECTION_LABEL[name]}.idx`} note={`${rows?.length ?? 0} found`} accent="var(--cyan)" key={name}>
        <Body flush>
          {rows && rows.length > 0 ? (
            <TableScroll label={SECTION_LABEL[name]}>
              <table>
                <thead>
                  <tr>{columns.map(column => <th key={column}>{column}</th>)}</tr>
                </thead>
                <tbody>{rows}</tbody>
              </table>
            </TableScroll>
          ) : (
            <Empty>No {SECTION_LABEL[name].toLowerCase()} match.</Empty>
          )}
        </Body>
      </Window>
    ) : null;

  return (
    <>
      {head(
        <span className="muted mono">
          {total} result{total === 1 ? '' : 's'}
          {skipped.length > 0
            ? ` · not searched: ${skipped.map(name => SECTION_LABEL[name].toLowerCase()).join(', ')} (monitor off${assetId !== null && skipped.includes('investigations') ? ', or not tied to an asset' : ''})`
            : ''}
        </span>
      )}

      {section(
        'assets',
        data.results.assets?.map(asset => (
          <tr key={asset.id}>
            <td>
              <strong>{asset.value}</strong>
              {asset.label ? <div className="muted">{asset.label}</div> : null}
            </td>
            <td className="mono">{asset.kind}</td>
            <td>{asset.ownership}</td>
            <td className="cell-actions">
              <Link className="button" to={`/breach${scopedSearch(asset.id)}`}>Scope to it</Link>
            </td>
          </tr>
        )),
        ['Asset', 'Kind', 'Ownership', '']
      )}

      {section(
        'incidents',
        data.results.incidents?.map(hit => (
          <tr key={hit.id}>
            <td>
              <Link to={incidentHref(hit.id, hit.kind)}>{hit.title}</Link>
              {hit.evidenceHint ? <div className="muted mono">{hit.evidenceHint}</div> : null}
            </td>
            <td><SeverityBadge severity={hit.severity} /></td>
            <td><StatusBadge status={hit.status} /></td>
            <td className="mono">{hit.sourceName}</td>
            <td className="muted">{relativeTime(hit.lastSeenAt)}</td>
          </tr>
        )),
        ['Incident', 'Severity', 'Status', 'Source', 'Last seen']
      )}

      {section(
        'reconFindings',
        data.results.reconFindings?.map(hit => (
          <tr key={hit.id}>
            <td>
              <Link to={`/recon/assets/${hit.assetId}`}>{hit.title ?? hit.url}</Link>
              <div className="muted mono">{hit.url}</div>
            </td>
            <td><SeverityBadge severity={hit.severity} /></td>
            <td><StatusBadge status={hit.status} /></td>
            <td className="mono">{hit.assetValue}</td>
            <td className="muted">{relativeTime(hit.observedAt)}</td>
          </tr>
        )),
        ['Finding', 'Severity', 'Status', 'Asset', 'Observed']
      )}

      {section(
        'investigations',
        data.results.investigations?.map(hit => (
          <tr key={hit.id}>
            <td><Link to={`/darkweb/investigations/${hit.id}`}>{hit.query}</Link></td>
            <td className="mono">{hit.status}</td>
            <td>{hit.resultCount}</td>
            <td className="muted">{relativeTime(hit.createdAt)}</td>
          </tr>
        )),
        ['Query', 'Status', 'Results', 'Started']
      )}
    </>
  );
}
