import { buildQuery, EMPTY, FILETYPES, type FieldState } from './fields';
import { parseQuery, type Parsed, type Token } from './parse';

/**
 * Load a parsed query into the builder's fields without losing or rewriting
 * anything. A token goes into a field only when the builder would write that
 * same text back; everything else stays in free-text `terms`, as written, with
 * a reason. The only rewrite is `filetype:` outside the field's list, which
 * moves to the free-text `ext:` field (an alias of `filetype:`).
 */

export interface LoadResult {
  fields: FieldState;
  /** What was kept as free text because no field could hold it as written. */
  leftover: Array<{ text: string; reason: string }>;
  /** The builder's output is not word-for-word what was loaded (order, or `filetype:` to `ext:`). */
  reordered: boolean;
}

const SINGLE_FIELDS = new Set(['site', 'intitle', 'inurl', 'intext', 'ext', 'after', 'before']);

type Key = keyof FieldState;

/** True when the builder, given only this value, would write exactly `text`. */
function fits(key: Key, value: string, text: string): boolean {
  return buildQuery({ ...EMPTY, [key]: value }) === text;
}

/** The index of the `)` that closes the `(` at `open`, or -1. */
function closeOf(tokens: Token[], open: number): number {
  let depth = 0;
  for (let k = open; k < tokens.length; k += 1) {
    if (tokens[k].kind === 'open') depth += 1;
    else if (tokens[k].kind === 'close') {
      depth -= 1;
      if (depth === 0) return k;
    }
  }
  return -1;
}

export function toFields(parsed: Parsed): LoadResult {
  const { source, tokens } = parsed;
  const text = (t: Token) => source.slice(t.span.start, t.span.end);
  const fields: FieldState = { ...EMPTY };
  const terms: string[] = [];
  const exclude: string[] = [];
  const leftover: LoadResult['leftover'] = [];

  const keep = (what: string, reason: string) => {
    terms.push(what);
    leftover.push({ text: what, reason });
  };
  const nearOr = (i: number) => tokens[i - 1]?.kind === 'or' || tokens[i + 1]?.kind === 'or';

  // An unclosed quote runs to the end of the query, so anything the builder writes after it would
  // be swallowed into the phrase. Keep the whole query as written instead.
  if (tokens.some(x => (x.kind === 'phrase' || x.kind === 'operator') && x.unclosed)) {
    const whole = source.trim();
    fields.terms = whole;
    return {
      fields,
      leftover: [{ text: whole, reason: 'an unclosed quote runs to the end of the query, so the whole query is kept as written' }],
      reordered: false,
    };
  }

  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];

    // `-(…)` negates a group; as separate pieces the minus would attach to something else.
    // A `-` followed by a space does the same to whatever comes next. Keep each pair whole.
    const next = tokens[i + 1];
    if ((t.kind === 'word' && t.text === '-' && next?.kind === 'open' && t.span.end === next.span.start) || (t.kind === 'danglingMinus' && next)) {
      const last = next.kind === 'open' ? closeOf(tokens, i + 1) : i + 1;
      if (last !== -1) {
        keep(source.slice(t.span.start, tokens[last].span.end), t.kind === 'danglingMinus' ? 'a minus followed by a space' : 'a negated group');
        i = last + 1;
        continue;
      }
    }

    if (t.kind === 'open') {
      const end = closeOf(tokens, i);
      if (end === -1) {
        keep(text(t), 'a parenthesis that never closes');
        i += 1;
        continue;
      }
      const inner = tokens.slice(i + 1, end);
      const items: string[] = [];
      let alternating = inner.length >= 3 && inner.length % 2 === 1;
      inner.forEach((x, k) => {
        if (!alternating) return;
        if (k % 2 === 1) {
          if (x.kind !== 'or') alternating = false;
        } else if (x.kind === 'word' && !x.negated && !x.text.includes(',')) items.push(x.text);
        else if (x.kind === 'phrase' && !x.negated && !x.unclosed && /\s/.test(x.text.trim()) && x.text === x.text.trim() && !x.text.includes(',')) items.push(x.text);
        else alternating = false;
      });
      const whole = source.slice(t.span.start, tokens[end].span.end);
      const besideOr = tokens[i - 1]?.kind === 'or' || tokens[end + 1]?.kind === 'or';
      if (besideOr) {
        keep(whole, 'part of an OR, so it stays where it is');
      } else if (alternating && fields.anyOf === '' && fits('anyOf', items.join(', '), whole)) {
        fields.anyOf = items.join(', ');
      } else {
        keep(whole, 'a group the builder cannot express (only a list of plain alternatives fits)');
      }
      i = end + 1;
      continue;
    }

    const standalone = (reason: string) => keep(text(t), reason);

    if (t.kind === 'close') standalone('a closing parenthesis with nothing to close');
    else if (t.kind === 'or') standalone('OR outside a parenthesised list');
    else if (t.kind === 'and') standalone('AND is read as a plain word');
    else if (t.kind === 'danglingMinus') standalone('a minus followed by a space');
    else if ((t.kind === 'phrase' || t.kind === 'operator') && t.unclosed) standalone('a quote that never closes');
    else if (nearOr(i) && t.kind !== 'word') standalone('part of an OR, so it stays where it is');
    else if (t.kind === 'phrase') {
      if (!t.negated && !t.unclosed && fields.phrase === '' && fits('phrase', t.text, text(t))) fields.phrase = t.text;
      else if (t.negated) standalone('a negated phrase');
      else if (t.unclosed) standalone('a quote that never closes');
      else standalone('a second phrase');
    } else if (t.kind === 'word') {
      if (t.negated && !nearOr(i) && fits('exclude', t.text, text(t))) exclude.push(t.text);
      else terms.push(text(t));
    } else {
      // operator
      const raw = text(t);
      if (t.negated) standalone('a negated operator');
      else if (t.value === '' || t.unclosed) standalone('an operator with nothing usable after it');
      else if (t.name.startsWith('allin')) standalone('an allin… operator covers every following term');
      else if (t.name === 'filetype') {
        if (FILETYPES.includes(t.value) && fields.filetype === '' && fits('filetype', t.value, raw)) fields.filetype = t.value;
        else if (fields.ext === '' && !t.quoted && fits('ext', t.value, `ext:${t.value}`)) fields.ext = t.value;
        else standalone('a second file type');
      } else if (SINGLE_FIELDS.has(t.name)) {
        const key = t.name as Key;
        if (fields[key] !== '') standalone(`a second ${t.name}:`);
        else if (fits(key, t.value, raw)) fields[key] = t.value;
        else standalone(`${t.name}: written in a form the field would change`);
      } else {
        standalone('an operator the builder has no field for');
      }
    }
    i += 1;
  }

  fields.terms = terms.join(' ');
  fields.exclude = exclude.join(' ');

  const built = buildQuery(fields);
  const order = (q: string) => parseQuery(q).tokens.map(x => q.slice(x.span.start, x.span.end)).join('\u0000');
  return { fields, leftover, reordered: order(built) !== order(source) };
}
