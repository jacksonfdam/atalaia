import type { SurfaceItem } from '../pages/recon/types';

const SEVERITY_RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
const rank = (item: SurfaceItem) => SEVERITY_RANK[String(item.details.severityHint)] ?? 0;

/** What the archive's own capture of an archived URL looks like, for a link the operator opens. */
export function archiveLink(item: SurfaceItem): string | null {
  const stamp = item.details.timestamp;
  if (item.kind !== 'archived_url' || typeof stamp !== 'string' || !/^\d{14}$/.test(stamp)) return null;
  return `https://web.archive.org/web/${stamp}/${item.value}`;
}

/** Archived hosts that are not a current subdomain: the ones nothing else still lists. */
export function onlyInArchive(hosts: SurfaceItem[], subdomains: SurfaceItem[]): SurfaceItem[] {
  const live = new Set(subdomains.map(item => item.value));
  // `alsoLive` is the server's answer against every subdomain; the list here may be changed-only.
  return hosts.filter(host => host.alsoLive !== true && !live.has(host.value));
}

/** Archived items first seen in the latest run that the archive section would show. */
export function newInArchive(items: SurfaceItem[]): number {
  const hosts = onlyInArchive(items.filter(item => item.kind === 'archived_host'), items.filter(item => item.kind === 'subdomain'));
  const urls = items.filter(item => item.kind === 'archived_url');
  return [...hosts, ...urls].filter(item => item.isNew).length;
}

/** Archived URLs grouped by their rule's category, worst first. */
export function groupByCategory(urls: SurfaceItem[]): Array<{ category: string; items: SurfaceItem[] }> {
  const groups = new Map<string, SurfaceItem[]>();
  for (const url of urls) {
    const category = typeof url.details.category === 'string' && url.details.category ? url.details.category : 'Other';
    groups.set(category, [...(groups.get(category) ?? []), url]);
  }
  return [...groups.entries()]
    .map(([category, items]) => ({ category, items: [...items].sort((a, b) => rank(b) - rank(a) || a.value.localeCompare(b.value)) }))
    .sort((a, b) => rank(b.items[0]) - rank(a.items[0]) || a.category.localeCompare(b.category));
}

/** What a domain's archive list was cut by in the run summary (`captures` or `urls`). */
export function truncationOf(summary: Record<string, unknown> | undefined, domain: string): Array<'captures' | 'urls'> {
  const raw = summary?.truncated;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(entry => entry && entry.domain === domain && (entry.what === 'captures' || entry.what === 'urls'))
    .map(entry => entry.what as 'captures' | 'urls');
}
