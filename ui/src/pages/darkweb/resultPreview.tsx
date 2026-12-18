import { useRef, useState } from 'react';
import { api, ApiError } from '../../api/client';

/**
 * On-demand preview of one investigation result. The server reads the page
 * over Tor when asked and stores nothing, so the text lives only here, for
 * as long as the row stays open. One preview is open at a time.
 */
export type PreviewState =
  | { url: string; state: 'loading' }
  | { url: string; state: 'ok'; title: string; text: string; finalUrl: string }
  | { url: string; state: 'withheld' }
  | { url: string; state: 'error'; error: string };

export function useResultPreview(investigationId: number | string | undefined) {
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const latest = useRef<string | null>(null);

  async function toggle(url: string) {
    if (preview?.url === url) {
      latest.current = null;
      setPreview(null);
      return;
    }
    latest.current = url;
    setPreview({ url, state: 'loading' });
    let next: PreviewState;
    try {
      const page = await api.post<{ title: string; text: string; finalUrl: string }>(
        `/darkweb/investigations/${investigationId}/preview`,
        { url },
      );
      next = { url, state: 'ok', ...page };
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) next = { url, state: 'withheld' };
      else next = { url, state: 'error', error: err instanceof Error ? err.message : String(err) };
    }
    // A slow answer for a row the operator has since closed or replaced is dropped.
    if (latest.current === url) setPreview(next);
  }

  return { preview, toggle };
}

export function PreviewPanel({ preview }: { preview: PreviewState }) {
  if (preview.state === 'loading') return <p className="muted">Reading over Tor… this usually takes 5–30 seconds.</p>;
  if (preview.state === 'withheld') return <p className="muted">Withheld: this page matched the abuse-material filter.</p>;
  if (preview.state === 'error') return <p className="muted">Could not read the page: {preview.error}</p>;
  return (
    <div>
      <p className="muted">
        Read over Tor just now · not saved{preview.finalUrl !== preview.url ? ` · ended at ${preview.finalUrl}` : ''}
      </p>
      {preview.title ? <p>{preview.title}</p> : null}
      <div className="prose">{preview.text || 'The page has no readable text.'}</div>
    </div>
  );
}
