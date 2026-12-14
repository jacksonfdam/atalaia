import { Link } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { Window, Body, Stat, Loading, Notice, Empty } from '../../components/ui';
import { ReconTabs } from './ReconTabs';
import type { CatalogPayload } from './types';

/**
 * Recon Monitor dashboard: how big the dork catalog is and how it breaks down by
 * category. Active scanning (providers, findings) is added with those pages;
 * passive browsing and the checklist generator live under Catalog.
 */
export function ReconOverview({ onAuthLost }: { onAuthLost: () => void }) {
  const catalog = useApi<CatalogPayload>('/recon-monitor/catalog', onAuthLost);

  if (catalog.loading) return <Loading what="recon catalog" />;

  const templates = catalog.data?.templates ?? [];
  const byCategory = templates.reduce<Record<string, number>>((acc, t) => {
    acc[t.category] = (acc[t.category] ?? 0) + 1;
    return acc;
  }, {});
  const enabled = templates.filter(t => t.enabled).length;

  return (
    <>
      <ReconTabs />

      {catalog.error ? <Notice kind="error">{catalog.error}</Notice> : null}

      <Window title="Dork catalog" note="passive — no outbound queries">
        <Body>
          <div className="stat-row">
            <Stat label="Templates" value={templates.length} />
            <Stat label="Enabled" value={enabled} />
            <Stat label="Categories" value={Object.keys(byCategory).length} />
          </div>
          {templates.length === 0 ? (
            <Empty>
              The catalog is empty. Import it from <Link to="/recon/catalog">Catalog</Link>.
            </Empty>
          ) : (
            <ul className="plain-list">
              {Object.entries(byCategory)
                .sort((a, b) => b[1] - a[1])
                .map(([category, count]) => (
                  <li key={category}>
                    <Link to={`/recon/catalog?category=${category}`}>{category}</Link> — {count}
                  </li>
                ))}
            </ul>
          )}
        </Body>
      </Window>
    </>
  );
}
