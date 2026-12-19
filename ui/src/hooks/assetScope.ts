import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

/**
 * The asset the console is scoped to, chosen in the top bar. It lives in the
 * URL (`?asset=12`), so a scoped page is a link you can send, the back button
 * undoes a change of scope, and every page reads it the same way.
 */
export function useAssetScope(): [number | null, (assetId: number | null) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get('asset');
  const assetId = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;

  const setAssetId = useCallback(
    (next: number | null) => {
      setParams(
        current => {
          const updated = new URLSearchParams(current);
          if (next === null) updated.delete('asset');
          else updated.set('asset', String(next));
          return updated;
        },
        { replace: false }
      );
    },
    [setParams]
  );

  return [assetId, setAssetId];
}

/** A link's search string that keeps the current scope. */
export function scopedSearch(assetId: number | null, extra?: Record<string, string>): string {
  const params = new URLSearchParams(extra);
  if (assetId !== null) params.set('asset', String(assetId));
  const text = params.toString();
  return text ? `?${text}` : '';
}
