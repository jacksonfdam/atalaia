import type { ReactNode } from 'react';
import { RULES_REVIEWED, type Finding, type Fix } from '../../lib/dorkLint';

/**
 * The linter's verdict on a query, for the Dork Builder. `certain` findings
 * name something Google ignores; `likely` ones name something that changes
 * what the query means, so the copy never promises an empty result. The
 * standing line is always shown: a clean lint is not a promise of results.
 */

/** The source with every finding's span wrapped in <mark>, overlaps merged. */
export function Highlighted({ source, findings }: { source: string; findings: Finding[] }) {
  const spans = findings
    .map(f => f.span)
    .filter(s => s.end > s.start)
    .sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else merged.push({ ...s });
  }
  const parts: ReactNode[] = [];
  let at = 0;
  merged.forEach((m, k) => {
    if (m.start > at) parts.push(source.slice(at, m.start));
    parts.push(<mark key={k}>{source.slice(m.start, m.end)}</mark>);
    at = m.end;
  });
  if (at < source.length) parts.push(source.slice(at));
  return <code className="lint-marked">{parts}</code>;
}

export function LintFindings({
  source, findings, onApplyFix,
}: {
  source: string;
  findings: Finding[];
  /** Omit for a read-only list (a built or loaded query is changed in the fields, not here). */
  onApplyFix?: (fix: Fix) => void;
}) {
  if (source.trim() === '') return null;
  return (
    <div className="lint">
      {findings.length > 0 ? (
        <ul className="plain-list lint-list">
          {findings.map((f, i) => (
            <li key={`${f.ruleId}-${f.span.start}-${i}`} className="lint-item" data-severity={f.severity}>
              <span className="lint-badge" data-certainty={f.certainty}>{f.severity} · {f.certainty}</span>{' '}
              <code>{source.slice(f.span.start, f.span.end)}</code>
              <span className="lint-message">{f.message}</span>
              {f.fix && onApplyFix ? (
                <button className="lint-fix" onClick={() => onApplyFix(f.fix as Fix)}>{f.fix.label}</button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="lint-note muted">
        {findings.length === 0 ? 'No known problem found. ' : ''}
        A clean lint is not a promise the search returns results. Google syntax only; rules reviewed {RULES_REVIEWED}.
      </p>
    </div>
  );
}
