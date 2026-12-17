import { useEffect, useState } from 'react';
import type { InvestigationStatus } from '../../types';

/** What each finished state means, in the operator's terms. */
export const STATUS_TEXT: Record<InvestigationStatus, string> = {
  queued: 'Waiting for the worker.',
  running: 'Searching, reading and writing the report.',
  ok: 'Report ready.',
  no_results: 'The engines answered, with nothing for this query.',
  engines_unreachable: 'No search engine answered. Check that Tor is running.',
  nothing_relevant: 'The model judged none of the results relevant to the query.',
  nothing_readable: 'None of the chosen pages could be read over Tor.',
  no_model: 'No model is configured: the result list is saved, but nothing was read or summarized.',
  failed: 'The run failed.',
};

export const isRunning = (status: InvestigationStatus) => status === 'queued' || status === 'running';

/** Calls `tick` every `ms` while `active`. */
export function usePoll(active: boolean, tick: () => void, ms = 4000) {
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(tick, ms);
    return () => window.clearInterval(timer);
  }, [active, tick, ms]);
}

/** An address as text, with a button that copies it. Never a link. */
export function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState<'idle' | 'ok' | 'failed'>('idle');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('ok');
    } catch {
      setCopied('failed');
    }
    window.setTimeout(() => setCopied('idle'), 1500);
  }
  return (
    <span className="mono" style={{ wordBreak: 'break-all', fontSize: '0.72rem' }}>
      {text}{' '}
      <button type="button" className="link" onClick={copy} aria-label={`Copy ${text}`}>
        {copied === 'ok' ? 'copied' : copied === 'failed' ? 'copy refused' : 'copy'}
      </button>
    </span>
  );
}
