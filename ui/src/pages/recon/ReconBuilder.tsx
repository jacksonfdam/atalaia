import { useMemo, useState } from 'react';
import { useApi } from '../../hooks/useApi';
import { Window, Body, Loading, Notice, Empty, identifierProps } from '../../components/ui';
import { ReconHead, ReconTabs } from './ReconTabs';
import type { CatalogPayload } from './types';
import { OPERATORS, type OperatorStatus as Status } from '../../lib/dorkLint/operators';
import {
  applyFix, buildQuery, EMPTY, FILETYPES, lint, parseQuery, toFields,
  type FieldState, type Finding, type LoadResult,
} from '../../lib/dorkLint';
import { Highlighted, LintFindings } from './LintFindings';

/**
 * The Advanced Dork Builder. It assembles a Google search query from labelled
 * operator fields and never sends anything anywhere: the query is built in the
 * browser and only leaves when the operator chooses "Run on Google". This mirrors
 * the Recon Monitor's outbound-free stance — the console composes the query, the
 * operator runs it by hand.
 *
 * Operator status badges come straight from Google's own position: only six
 * operators are DOCUMENTED; the rest work but are UNDOCUMENTED and removable
 * without notice. We surface that so the operator knows what they are relying on.
 */

function StatusBadge({ status }: { status: Status }) {
  return <span className="op-status" data-status={status}>{status}</span>;
}

function Field({
  label, hint, status, children,
}: {
  label: string;
  hint: string;
  status: Status;
  children: React.ReactNode;
}) {
  return (
    <label className="dork-field">
      <span className="dork-field-head">
        <code>{label}</code> <StatusBadge status={status} />
      </span>
      {children}
      <span className="dork-field-hint">{hint}</span>
    </label>
  );
}

export function ReconBuilder({ onAuthLost }: { onAuthLost: () => void }) {
  const [f, setF] = useState<FieldState>(EMPTY);
  const [copied, setCopied] = useState(false);

  const query = useMemo(() => buildQuery(f), [f]);
  const queryFindings = useMemo(() => lint(query).findings, [query]);

  // A pasted query is linted live; "Load into builder" is the only way one enters the fields.
  const [pasted, setPasted] = useState('');
  const pastedFindings = useMemo(() => lint(pasted).findings, [pasted]);
  // What the last load made of its text: the findings are about that text, not the rebuilt query.
  const [loaded, setLoaded] = useState<{ source: string; findings: Finding[]; result: LoadResult } | null>(null);

  function loadText(text: string) {
    const result = toFields(parseQuery(text));
    setF(result.fields);
    setLoaded({ source: text, findings: lint(text).findings, result });
    setCopied(false);
  }

  function set<K extends keyof FieldState>(key: K, value: FieldState[K]) {
    setF(prev => ({ ...prev, [key]: value }));
    setCopied(false);
  }

  async function copy() {
    if (!query) return;
    try {
      await navigator.clipboard.writeText(query);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function run() {
    if (!query) return;
    const url = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  // Library: reuse the DB-backed dork catalog rather than ship a second list.
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const params = new URLSearchParams();
  if (category) params.set('category', category);
  if (search) params.set('search', search);
  const catalog = useApi<CatalogPayload>(
    `/recon-monitor/catalog${params.toString() ? `?${params}` : ''}`,
    onAuthLost,
  );
  const templates = catalog.data?.templates ?? [];
  const categories = useMemo(
    () => [...new Set(templates.map(t => t.category))].sort(),
    [templates],
  );

  // Selection is over what is on screen: All/None act on the filtered list, and a
  // filter change never leaves a hidden row selected.
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [onlyStack, setOnlyStack] = useState(false);
  const stack = catalog.data?.stack;
  const shown = onlyStack ? templates.filter(t => t.relevant) : templates;
  const chosen = shown.filter(t => picked.has(t.id));

  function togglePick(id: number, on: boolean) {
    setPicked(prev => {
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  }

  const [copiedMany, setCopiedMany] = useState(false);

  /** One query per line, scoped with the builder's site: when it is filled in. */
  async function copySelected() {
    const site = f.site.trim();
    const lines = chosen.map(t => (site && !/\bsite:/i.test(t.dork) ? `site:${site} ${t.dork}` : t.dork));
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedMany(true);
    } catch {
      setCopiedMany(false);
    }
  }

  /** Load a catalog dork into the builder's fields as an editable starting point. */
  function load(dork: string) {
    loadText(dork);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function runDork(dork: string) {
    window.open(
      `https://www.google.com/search?q=${encodeURIComponent(dork)}`,
      '_blank', 'noopener,noreferrer',
    );
  }

  return (
    <>
      <ReconHead onAuthLost={onAuthLost} />
      <ReconTabs />

      <Window title="Paste a query" note="lint a dork, then load it" accent="var(--green)">
        <Body>
          <textarea className="dork-paste" rows={3} placeholder='site: example.com intitle:index of "admin'
            value={pasted} onChange={e => setPasted(e.target.value)} aria-label="Query to lint" {...identifierProps} />
          {pasted.trim() ? <Highlighted source={pasted} findings={pastedFindings} /> : null}
          <LintFindings source={pasted} findings={pastedFindings}
            onApplyFix={fix => setPasted(applyFix(pasted, fix))} />
          <div className="dork-actions">
            <button className="primary" onClick={() => loadText(pasted)} disabled={!pasted.trim()}>
              Load into builder
            </button>
            <button onClick={() => setPasted('')} disabled={!pasted}>Clear</button>
          </div>
        </Body>
      </Window>

      <Window
        title="Advanced Dork Builder"
        note="client-side — nothing you type is sent until you Run on Google"
        accent="var(--blue)"
      >
        <Body>
          <div className="dork-grid">
            <Field label="site:" hint="Documented. Domain, subdomain or path prefix." status="DOCUMENTED">
              <input placeholder="example.com" value={f.site}
                onChange={e => set('site', e.target.value)} {...identifierProps} />
            </Field>

            <Field label="terms" hint="Free text, combined with an implicit AND." status="DOCUMENTED">
              <input placeholder="annual report" value={f.terms}
                onChange={e => set('terms', e.target.value)} />
            </Field>

            <Field label={'"…"'} hint="Documented. Exact phrase, suppresses synonyms." status="DOCUMENTED">
              <input placeholder="internal use only" value={f.phrase}
                onChange={e => set('phrase', e.target.value)} />
            </Field>

            <Field label="filetype:" hint="Documented. Keyed to a file extension." status="DOCUMENTED">
              <select value={f.filetype} onChange={e => set('filetype', e.target.value)}>
                <option value="">Any</option>
                {FILETYPES.map(ext => <option key={ext} value={ext}>{ext}</option>)}
              </select>
            </Field>

            <Field label="ext:" hint="Undocumented but working. Alias of filetype:, accepts any extension." status="UNDOCUMENTED">
              <input placeholder="bak" value={f.ext}
                onChange={e => set('ext', e.target.value)} {...identifierProps} />
            </Field>

            <Field label="a OR b" hint="Undocumented but working. Comma separated alternatives, grouped for you." status="UNDOCUMENTED">
              <input placeholder="password, secret, token" value={f.anyOf}
                onChange={e => set('anyOf', e.target.value)} />
            </Field>

            <Field label="intitle:" hint="Undocumented but working. Word in the title." status="UNDOCUMENTED">
              <input placeholder="index of" value={f.intitle}
                onChange={e => set('intitle', e.target.value)} {...identifierProps} />
            </Field>

            <Field label="inurl:" hint="Undocumented but working. Word in the URL." status="UNDOCUMENTED">
              <input placeholder="admin" value={f.inurl}
                onChange={e => set('inurl', e.target.value)} {...identifierProps} />
            </Field>

            <Field label="intext:" hint="Undocumented but working. Word in the body." status="UNDOCUMENTED">
              <input placeholder="confidential" value={f.intext}
                onChange={e => set('intext', e.target.value)} />
            </Field>

            <Field label="- exclude" hint="Documented. Space-separated terms to subtract." status="DOCUMENTED">
              <input placeholder="template sample" value={f.exclude}
                onChange={e => set('exclude', e.target.value)} />
            </Field>

            <Field label="after:" hint="Documented. YYYY-MM-DD or a year." status="DOCUMENTED">
              <input placeholder="2024-01-01" value={f.after}
                onChange={e => set('after', e.target.value)} {...identifierProps} />
            </Field>

            <Field label="before:" hint="Documented. YYYY-MM-DD or a year." status="DOCUMENTED">
              <input placeholder="2026-09-01" value={f.before}
                onChange={e => set('before', e.target.value)} {...identifierProps} />
            </Field>
          </div>

          <div className="dork-output" aria-live="polite">
            {query || <span className="muted">Your query will appear here</span>}
          </div>

          <LintFindings source={query} findings={queryFindings} />

          <div className="dork-actions">
            <button className="primary" onClick={copy} disabled={!query}>
              {copied ? 'Copied' : 'Copy query'}
            </button>
            <button onClick={run} disabled={!query}>Run on Google ↗</button>
            <button onClick={() => { setF(EMPTY); setCopied(false); setLoaded(null); }} disabled={query === '' && !loaded}>
              Reset
            </button>
          </div>
        </Body>
      </Window>

      {loaded ? (
        <Window title="Found in what you loaded" note="about the text as loaded, not the rebuilt query" accent="var(--orange)">
          <Body>
            <Highlighted source={loaded.source} findings={loaded.findings} />
            <LintFindings source={loaded.source} findings={loaded.findings} />
            {loaded.result.leftover.length > 0 ? (
              <Notice kind="warn">
                Kept as free text, exactly as written:
                <ul className="plain-list">
                  {loaded.result.leftover.map((l, k) => (
                    <li key={k}><code>{l.text}</code> <span className="muted">— {l.reason}</span></li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            {loaded.result.reordered ? (
              <Notice kind="warn">The builder's query is not word-for-word what you loaded: it writes the fields in its own order, and file types it has no list entry for as <code>ext:</code>.</Notice>
            ) : null}
          </Body>
        </Window>
      ) : null}

      <Window title="Operator reference" note="where Google stands on each operator" accent="var(--blue)">
        <Body>
          <ul className="plain-list">
            {OPERATORS.map(o => (
              <li key={o.op}>
                <code>{o.op}</code> <StatusBadge status={o.status} /> <span className="muted">{o.meaning}</span>
              </li>
            ))}
          </ul>
        </Body>
      </Window>

      <Window title="Dork library" note="from the catalog — Load one to start from it" accent="var(--pink)">
        <Body>
          <div className="filters">
            <input placeholder="Search dorks…" value={search}
              onChange={e => setSearch(e.target.value)} {...identifierProps} />
            <select value={category} onChange={e => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {categories.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            {stack?.filtered ? (
              <label>
                <input type="checkbox" checked={onlyStack} onChange={e => setOnlyStack(e.target.checked)} /> Only my stack
              </label>
            ) : null}
          </div>

          <div className="filters">
            <button onClick={() => { setPicked(new Set(shown.map(t => t.id))); setCopiedMany(false); }}
              disabled={shown.length === 0 || chosen.length === shown.length}>
              Select all
            </button>
            <button onClick={() => { setPicked(new Set()); setCopiedMany(false); }} disabled={picked.size === 0}>
              Select none
            </button>
            <button className="primary" onClick={copySelected} disabled={chosen.length === 0}>
              {copiedMany ? 'Copied' : `Copy selected (${chosen.length})`}
            </button>
            {f.site.trim() ? <span className="muted">scoped to site:{f.site.trim()}</span> : null}
          </div>

          {catalog.error ? <Notice kind="error">{catalog.error}</Notice> : null}

          {catalog.loading ? (
            <Loading what="library" />
          ) : shown.length === 0 ? (
            <Empty>No dorks match. Seed the catalog from the Catalog tab.</Empty>
          ) : (
            <ul className="plain-list">
              {shown.map(t => (
                <li key={t.id} className="library-row">
                  <input type="checkbox" aria-label={`Select ${t.title ?? t.externalId}`}
                    checked={picked.has(t.id)} onChange={e => { togglePick(t.id, e.target.checked); setCopiedMany(false); }} />
                  <div>
                    <strong>{t.title ?? t.externalId}</strong>{' '}
                    <span className="muted">[{t.category}]</span>
                    {!t.relevant ? <span className="muted"> — not in your stack</span> : null}
                    <code className="dork">{t.dork}</code>
                    {t.remediation ? (
                      <details>
                        <summary>How to fix</summary>
                        <p>{t.remediation}</p>
                      </details>
                    ) : null}
                  </div>
                  <div className="library-row-actions">
                    <button onClick={() => load(t.dork)}>Load</button>
                    <button onClick={() => runDork(t.dork)}>Run ↗</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Body>
      </Window>
    </>
  );
}
