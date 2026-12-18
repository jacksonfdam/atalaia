import { useMemo, useState } from 'react';
import { useApi } from '../../hooks/useApi';
import { Window, Body, Loading, Notice, Empty, identifierProps } from '../../components/ui';
import { ReconHead, ReconTabs } from './ReconTabs';
import type { CatalogPayload } from './types';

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

type Status = 'DOCUMENTED' | 'UNDOCUMENTED' | 'UNRELIABLE' | 'DEGRADED' | 'RETIRED';

/**
 * Every operator and where Google stands on it, as tracked by
 * google-dorks.com/commands (22 operators, reviewed 2026-10). DOCUMENTED is
 * Google's own help page; UNDOCUMENTED works but may go without notice;
 * UNRELIABLE returns unverified results; DEGRADED is stripped or announced for
 * removal; RETIRED no longer works. The builder only offers fields for operators
 * that still work, and this table says why the others are absent.
 */
const OPERATORS: Array<{ op: string; status: Status; meaning: string }> = [
  { op: '"phrase"', status: 'DOCUMENTED', meaning: 'Exact phrase.' },
  { op: 'site:', status: 'DOCUMENTED', meaning: 'Limit to a domain or path. site:*.example.com is an undocumented subdomain wildcard.' },
  { op: '-term', status: 'DOCUMENTED', meaning: 'Exclude a term.' },
  { op: 'filetype:', status: 'DOCUMENTED', meaning: 'Limit to a file extension.' },
  { op: 'before:', status: 'DOCUMENTED', meaning: 'Results updated before a date.' },
  { op: 'after:', status: 'DOCUMENTED', meaning: 'Results updated after a date.' },
  { op: 'intitle:', status: 'UNDOCUMENTED', meaning: 'Term in the page title.' },
  { op: 'allintitle:', status: 'UNDOCUMENTED', meaning: 'Every following term in the title.' },
  { op: 'inurl:', status: 'UNDOCUMENTED', meaning: 'Term in the URL.' },
  { op: 'allinurl:', status: 'UNDOCUMENTED', meaning: 'Every following term in the URL.' },
  { op: 'intext:', status: 'UNDOCUMENTED', meaning: 'Term in the body.' },
  { op: 'allintext:', status: 'UNDOCUMENTED', meaning: 'Every following term in the body.' },
  { op: 'ext:', status: 'UNDOCUMENTED', meaning: 'Alias of filetype:.' },
  { op: 'OR  |', status: 'UNDOCUMENTED', meaning: 'Either term. OR must be capitalised; group with parentheses.' },
  { op: '*', status: 'UNDOCUMENTED', meaning: 'Wildcard for one word inside a quoted phrase.' },
  { op: '..', status: 'UNDOCUMENTED', meaning: 'Inclusive numeric range, e.g. 2020..2024.' },
  { op: 'AROUND(n)', status: 'UNRELIABLE', meaning: 'Proximity search; results are unverified.' },
  { op: 'info:', status: 'DEGRADED', meaning: 'Stripped in 2017.' },
  { op: 'related:', status: 'DEGRADED', meaning: 'Announced for removal in July 2023.' },
  { op: 'cache:', status: 'RETIRED', meaning: 'Documentation removed September 2024.' },
  { op: 'link:', status: 'RETIRED', meaning: 'Removed; confirmed in 2017.' },
  { op: '+term', status: 'RETIRED', meaning: 'Removed in 2011; use quotes instead.' },
];

/** A value that carries spaces needs quoting, or the operator binds the first word only. */
function quoteIfNeeded(value: string): string {
  const v = value.trim();
  if (!v) return '';
  return /\s/.test(v) ? `"${v}"` : v;
}

/** Google indexes these non-HTML formats; the list is the common, useful subset. */
const FILETYPES = [
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'txt',
  'xml', 'json', 'sql', 'log', 'env', 'ini', 'conf', 'bak', 'zip',
];

interface FieldState {
  site: string;
  terms: string;
  phrase: string;
  filetype: string;
  ext: string;
  anyOf: string;
  intitle: string;
  inurl: string;
  intext: string;
  exclude: string;
  after: string;
  before: string;
}

const EMPTY: FieldState = {
  site: '', terms: '', phrase: '', filetype: '', ext: '', anyOf: '', intitle: '',
  inurl: '', intext: '', exclude: '', after: '', before: '',
};

/**
 * Narrowing order, per Google's own guidance: scope first (site), then shape
 * (filetype / intitle / inurl), then content (terms / phrase / intext), then
 * subtract the noise (exclude), then dates.
 */
function buildQuery(f: FieldState): string {
  const parts: string[] = [];

  const site = f.site.trim();
  if (site) parts.push(`site:${site}`);

  if (f.filetype) parts.push(`filetype:${f.filetype}`);

  const ext = f.ext.trim().replace(/^\.+/, '');
  if (ext) parts.push(`ext:${ext}`);

  const intitle = f.intitle.trim();
  if (intitle) parts.push(`intitle:${quoteIfNeeded(intitle)}`);

  const inurl = f.inurl.trim();
  if (inurl) parts.push(`inurl:${quoteIfNeeded(inurl)}`);

  const terms = f.terms.trim();
  if (terms) parts.push(terms);

  const phrase = f.phrase.trim();
  if (phrase) parts.push(`"${phrase.replace(/^"+|"+$/g, '')}"`);

  const intext = f.intext.trim();
  if (intext) parts.push(`intext:${quoteIfNeeded(intext)}`);

  // Alternatives are grouped: without the parentheses OR would bind to the
  // operators around it and change what the query means.
  const alternatives = f.anyOf.split(/[,\n]+/).map(w => quoteIfNeeded(w)).filter(Boolean);
  if (alternatives.length === 1) parts.push(alternatives[0]);
  else if (alternatives.length > 1) parts.push(`(${alternatives.join(' OR ')})`);

  // Exclusions are space-separated words; each gets its own leading minus, with
  // no space after it (`-draft` excludes, `- draft` does not).
  for (const word of f.exclude.split(/\s+/)) {
    const w = word.trim().replace(/^-+/, '');
    if (w) parts.push(`-${w}`);
  }

  const after = f.after.trim();
  if (after) parts.push(`after:${after}`);

  const before = f.before.trim();
  if (before) parts.push(`before:${before}`);

  return parts.join(' ');
}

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

  /** Drop a catalog dork into the free-text field as an editable starting point. */
  function load(dork: string) {
    setF({ ...EMPTY, terms: dork });
    setCopied(false);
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

          <div className="dork-actions">
            <button className="primary" onClick={copy} disabled={!query}>
              {copied ? 'Copied' : 'Copy query'}
            </button>
            <button onClick={run} disabled={!query}>Run on Google ↗</button>
            <button onClick={() => { setF(EMPTY); setCopied(false); }} disabled={query === ''}>
              Reset
            </button>
          </div>
        </Body>
      </Window>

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
