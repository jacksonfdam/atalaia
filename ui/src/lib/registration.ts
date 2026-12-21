import type { SurfaceUnavailable } from '../pages/recon/types';

/** The `summary.unavailable` a surface run recorded, kept only where it has the expected shape. */
export function unavailableOf(summary: Record<string, unknown> | undefined): SurfaceUnavailable[] {
  const raw = summary?.unavailable;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is SurfaceUnavailable =>
      Boolean(entry) && typeof entry.domain === 'string' && typeof entry.kind === 'string' && typeof entry.reason === 'string'
  );
}

/** Whole days from today to a `YYYY-MM-DD` date (negative once past), or null for anything else. */
export function daysUntil(date: string, now: Date = new Date()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const at = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(at)) return null;
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  return Math.round((at - today) / 86_400_000);
}
