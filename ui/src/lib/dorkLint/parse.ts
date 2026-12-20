/**
 * A forgiving parser for Google queries. It never throws: whatever the input,
 * it returns tokens with spans into the source, and a malformed construct (an
 * unclosed quote, an operator with nothing after it) is represented as such
 * rather than rejected, so the rules can talk about it.
 *
 * One left-to-right scan, each character visited once, so cost is linear.
 */

/** [start, end) UTF-16 offsets into the source. */
export interface Span {
  start: number;
  end: number;
}

export type Token =
  | { kind: 'word'; text: string; negated: boolean; span: Span }
  /** `text` is without the quotes. */
  | { kind: 'phrase'; text: string; negated: boolean; unclosed: boolean; span: Span }
  | {
      kind: 'operator';
      /** Lower-cased. */
      name: string;
      negated: boolean;
      /** '' when nothing follows the colon. */
      value: string;
      quoted: boolean;
      unclosed: boolean;
      /** `site: x.com`: the colon is followed by whitespace and the value is a separate token. */
      spaceAfterColon: boolean;
      span: Span;
      nameSpan: Span;
    }
  /** `OR`, `or` or `|`. */
  | { kind: 'or'; text: string; span: Span }
  /** `AND` or `and`: not an operator in Google, a plain word that reads like one. */
  | { kind: 'and'; text: string; span: Span }
  | { kind: 'open'; span: Span }
  | { kind: 'close'; span: Span }
  /** A `-` followed by whitespace or the end of the input. */
  | { kind: 'danglingMinus'; span: Span };

export interface Parsed {
  source: string;
  tokens: Token[];
}

const isSpace = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v' || /\s/.test(ch);
const OPERATOR_HEAD = /[A-Za-z]+:/y;

export function parseQuery(source: string): Parsed {
  const tokens: Token[] = [];
  const n = source.length;
  let i = 0;

  /** End of a bare run: whitespace, or a `)` that closes nothing opened inside the run (so `AROUND(3)` stays whole). */
  function runEnd(from: number): number {
    let depth = 0;
    let k = from;
    while (k < n) {
      const ch = source[k];
      if (isSpace(ch)) break;
      if (ch === ')' && depth === 0) break;
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      k += 1;
    }
    return k;
  }

  /** One phrase starting at the quote at `from`; returns the text, whether it closed, and the end offset. */
  function readQuoted(from: number): { text: string; unclosed: boolean; end: number } {
    const close = source.indexOf('"', from + 1);
    return close === -1
      ? { text: source.slice(from + 1), unclosed: true, end: n }
      : { text: source.slice(from + 1, close), unclosed: false, end: close + 1 };
  }

  /** Read the unit that starts at `from`; `start` is where the token's span starts (it includes a leading minus). */
  function readUnit(start: number, from: number, negated: boolean): number {
    const ch = source[from];

    if (ch === '"') {
      const q = readQuoted(from);
      tokens.push({ kind: 'phrase', text: q.text, negated, unclosed: q.unclosed, span: { start, end: q.end } });
      return q.end;
    }

    OPERATOR_HEAD.lastIndex = from;
    const head = OPERATOR_HEAD.exec(source);
    if (head && source.slice(from + head[0].length, from + head[0].length + 2) !== '//') {
      const nameEnd = from + head[0].length - 1;
      const valueStart = nameEnd + 1;
      const name = source.slice(from, nameEnd).toLowerCase();
      const nameSpan = { start: from, end: nameEnd };
      if (source[valueStart] === '"') {
        const q = readQuoted(valueStart);
        tokens.push({
          kind: 'operator', name, negated, value: q.text, quoted: true, unclosed: q.unclosed,
          spaceAfterColon: false, span: { start, end: q.end }, nameSpan,
        });
        return q.end;
      }
      if (valueStart >= n || isSpace(source[valueStart])) {
        tokens.push({
          kind: 'operator', name, negated, value: '', quoted: false, unclosed: false,
          spaceAfterColon: valueStart < n, span: { start, end: valueStart }, nameSpan,
        });
        return valueStart;
      }
      const end = runEnd(valueStart);
      tokens.push({
        kind: 'operator', name, negated, value: source.slice(valueStart, end), quoted: false, unclosed: false,
        spaceAfterColon: false, span: { start, end }, nameSpan,
      });
      return end;
    }

    const end = runEnd(from);
    if (end === from) {
      // Nothing readable here (a paren right after a minus): keep the minus as a word and move on.
      tokens.push({ kind: 'word', text: source.slice(start, from) || ch, negated: false, span: { start, end: Math.max(from, start + 1) } });
      return Math.max(from, start + 1);
    }
    const text = source.slice(from, end);
    const lower = text.toLowerCase();
    if (!negated && (text === '|' || lower === 'or')) tokens.push({ kind: 'or', text, span: { start, end } });
    else if (!negated && lower === 'and') tokens.push({ kind: 'and', text, span: { start, end } });
    else tokens.push({ kind: 'word', text, negated, span: { start, end } });
    return end;
  }

  while (i < n) {
    const ch = source[i];
    if (isSpace(ch)) {
      i += 1;
    } else if (ch === '(') {
      tokens.push({ kind: 'open', span: { start: i, end: i + 1 } });
      i += 1;
    } else if (ch === ')') {
      tokens.push({ kind: 'close', span: { start: i, end: i + 1 } });
      i += 1;
    } else if (ch === '-') {
      const next = i + 1;
      if (next >= n || isSpace(source[next])) {
        tokens.push({ kind: 'danglingMinus', span: { start: i, end: i + 1 } });
        i += 1;
      } else if (source[next] === '(' || source[next] === ')') {
        tokens.push({ kind: 'word', text: '-', negated: false, span: { start: i, end: i + 1 } });
        i += 1;
      } else {
        i = readUnit(i, next, true);
      }
    } else {
      i = readUnit(i, i, false);
    }
  }

  return { source, tokens };
}
