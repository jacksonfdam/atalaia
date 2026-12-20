/**
 * The Advanced Dork Builder's field state and the query it assembles. It lives
 * here, apart from the React page, so the linter's query-to-fields converter
 * can use the very same definitions and the two can never drift.
 */

/** A value that carries spaces needs quoting, or the operator binds the first word only. */
export function quoteIfNeeded(value: string): string {
  const v = value.trim();
  if (!v) return '';
  return /\s/.test(v) ? `"${v}"` : v;
}

/** Google indexes these non-HTML formats; the list is the common, useful subset. */
export const FILETYPES: readonly string[] = [
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'txt',
  'xml', 'json', 'sql', 'log', 'env', 'ini', 'conf', 'bak', 'zip',
];

export interface FieldState {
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

export const EMPTY: FieldState = {
  site: '', terms: '', phrase: '', filetype: '', ext: '', anyOf: '', intitle: '',
  inurl: '', intext: '', exclude: '', after: '', before: '',
};

/**
 * Narrowing order, per Google's own guidance: scope first (site), then shape
 * (filetype / intitle / inurl), then content (terms / phrase / intext), then
 * subtract the noise (exclude), then dates.
 */
export function buildQuery(f: FieldState): string {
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
