import { useState } from 'react';
import { api } from '../api/client';
import { Notice, formatDate } from './ui';
import type { Assessment } from '../types';

/**
 * The model's risk opinion as a small badge, outlined and prefixed "AI" so it is
 * never mistaken for the rule severity beside it. Nothing when there is none.
 */
export function AiRiskBadge({ assessment }: { assessment: Assessment | null | undefined }) {
  if (!assessment || assessment.error !== undefined) return null;
  return (
    <span className="badge ai-risk" title={`Model's opinion (${assessment.model}) — not the rule severity`}>
      {assessment.risk}
    </span>
  );
}

/**
 * The model's assessment of one breach incident or recon finding, with a
 * Regenerate button (POST …/assessment, answered 202). Context only: severity
 * and alerting are decided by the rules, never by this.
 */
export function AssessmentPanel({
  assessment,
  regeneratePath,
  onRegenerated,
}: {
  assessment: Assessment | null | undefined;
  regeneratePath: string;
  onRegenerated?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function regenerate() {
    setBusy(true);
    setMessage(null);
    try {
      await api.post(regeneratePath);
      setMessage({ kind: 'ok', text: 'Assessment queued — reload in a few seconds.' });
      onRegenerated?.();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section style={{ marginTop: '0.6rem' }}>
      <div className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
        <h3 style={{ margin: 0, fontSize: '0.8rem' }}>AI assessment</h3>
        <AiRiskBadge assessment={assessment} />
        <button disabled={busy} onClick={regenerate} style={{ marginLeft: 'auto' }}>
          Regenerate
        </button>
      </div>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}

      {!assessment ? <p className="muted">Assessment pending.</p> : null}
      {assessment && assessment.error !== undefined ? (
        <p className="muted">Assessment unavailable: {assessment.error}</p>
      ) : null}
      {assessment && assessment.error === undefined ? (
        <>
          <p style={{ margin: '0.4rem 0' }}>{assessment.summary}</p>
          <p className="muted" style={{ margin: '0 0 0.4rem' }}>
            {assessment.reasoning}
          </p>
          {assessment.nextSteps.length > 0 ? (
            <ul style={{ margin: '0 0 0.4rem', paddingLeft: '1.1rem' }}>
              {assessment.nextSteps.map(step => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          ) : null}
          <p className="muted" style={{ fontSize: '0.62rem', margin: 0 }}>
            {assessment.model} · {formatDate(assessment.generatedAt)} · the model's opinion, not the rule severity
          </p>
        </>
      ) : null}
    </section>
  );
}
