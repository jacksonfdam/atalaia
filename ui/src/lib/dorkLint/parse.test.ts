import { describe, expect, test } from 'vitest';
import { parseQuery, type Token } from './parse';

const kinds = (q: string) => parseQuery(q).tokens.map(t => t.kind);
const only = (q: string): Token => {
  const { tokens } = parseQuery(q);
  expect(tokens).toHaveLength(1);
  return tokens[0];
};
const slice = (q: string, t: Token) => q.slice(t.span.start, t.span.end);

/** Real-looking dorks, used for the bounds check and (in later tasks) the zero-findings corpus. */
export const CORPUS = [
  'site:example.com filetype:pdf "internal use only"',
  'intitle:"index of" site:example.com -inurl:html',
  'site:*.example.com inurl:admin',
  '(site:a.com OR site:b.com) password',
  'filetype:pdf OR filetype:doc confidential',
  'site:example.com ext:env OR ext:bak',
  'intext:"api_key" -example -sample',
  'site:example.com after:2024-01-01 before:2026-09-01',
  'a | b c',
  'allintitle:index of',
  '"BEGIN RSA PRIVATE KEY" filetype:key',
  'inurl:wp-config.php intext:DB_PASSWORD',
  'site:example.com "Powered by" -forum',
  'e-mail well-known 2020..2024',
  'site:example.com intitle:login -intitle:logout',
  'filetype:xlsx site:example.com intext:password',
  'site:github.com example.com password',
  'intitle:index.of "parent directory" site:example.com',
  'inurl:"/phpmyadmin/" site:example.com',
  'site:s3.amazonaws.com example',
];

describe('parseQuery', () => {
  test('splits words, phrases and operators with exact spans', () => {
    const q = 'site:a.com "x y" -z word';
    const { tokens } = parseQuery(q);
    expect(tokens.map(t => t.kind)).toEqual(['operator', 'phrase', 'word', 'word']);
    expect(tokens.map(t => slice(q, t))).toEqual(['site:a.com', '"x y"', '-z', 'word']);
    expect(tokens[0]).toMatchObject({ name: 'site', value: 'a.com', negated: false, quoted: false });
    expect(tokens[1]).toMatchObject({ text: 'x y', unclosed: false });
    expect(tokens[2]).toMatchObject({ text: 'z', negated: true });
  });

  test('an operator keeps a quoted value together and lower-cases its name', () => {
    const t = only('INTITLE:"index of"');
    expect(t).toMatchObject({ kind: 'operator', name: 'intitle', value: 'index of', quoted: true, unclosed: false });
  });

  test('a colon followed by a space is an operator with an empty value and the next word separate', () => {
    const { tokens } = parseQuery('site: x.com');
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toMatchObject({ kind: 'operator', name: 'site', value: '', spaceAfterColon: true });
    expect(tokens[1]).toMatchObject({ kind: 'word', text: 'x.com' });
  });

  test('quoted text hides operator-looking content', () => {
    for (const q of ['"site: x"', '"cache:"', '"a OR b ( ) -c"']) {
      expect(kinds(q)).toEqual(['phrase']);
    }
  });

  test('an unclosed quote runs to the end and is flagged', () => {
    const q = 'a "index of';
    const { tokens } = parseQuery(q);
    expect(tokens[1]).toMatchObject({ kind: 'phrase', text: 'index of', unclosed: true });
    expect(slice(q, tokens[1])).toBe('"index of');
  });

  test.each(['e-mail', 'well-known', 'a-b', 'x-y-z'])('a hyphen inside %s is not a minus', word => {
    expect(only(word)).toMatchObject({ kind: 'word', text: word, negated: false });
  });

  test('a leading hyphen negates, including a number', () => {
    expect(only('-1')).toMatchObject({ kind: 'word', text: '1', negated: true });
    expect(only('-site:x.com')).toMatchObject({ kind: 'operator', name: 'site', negated: true });
    expect(only('-"a b"')).toMatchObject({ kind: 'phrase', negated: true });
  });

  test('2020..2024, * and +term are plain words', () => {
    for (const w of ['2020..2024', '*', '+password', 'AROUND(3)', 'c++']) {
      expect(only(w)).toMatchObject({ kind: 'word', text: w });
    }
  });

  test('a URL is a word, not an operator', () => {
    expect(only('https://example.com/a')).toMatchObject({ kind: 'word' });
  });

  test('OR | or AND and are or/and tokens', () => {
    expect(parseQuery('a OR b | c or d').tokens.filter(t => t.kind === 'or').map(t => (t as { text: string }).text)).toEqual(['OR', '|', 'or']);
    expect(parseQuery('a AND b and c').tokens.filter(t => t.kind === 'and')).toHaveLength(2);
    expect(only('ORACLE')).toMatchObject({ kind: 'word' });
  });

  test('parentheses are tokens, and a close paren does not stick to the word before it', () => {
    const q = '(site:a.com OR site:b.com) x';
    expect(kinds(q)).toEqual(['open', 'operator', 'or', 'operator', 'close', 'word']);
    expect(parseQuery(q).tokens[3]).toMatchObject({ name: 'site', value: 'b.com' });
  });

  test('a dangling minus is its own token', () => {
    expect(kinds('- draft')).toEqual(['danglingMinus', 'word']);
  });

  test('empty and whitespace-only input give no tokens', () => {
    expect(parseQuery('').tokens).toEqual([]);
    expect(parseQuery('  \n\t ').tokens).toEqual([]);
  });

  test.each(['site:', '-', 'intitle:"', 'site:"', '(', ')', '"', '--', '-(', ':', 'a:'])('%j does not throw', q => {
    expect(() => parseQuery(q)).not.toThrow();
    for (const t of parseQuery(q).tokens) {
      expect(t.span.start).toBeGreaterThanOrEqual(0);
      expect(t.span.end).toBeLessThanOrEqual(q.length);
    }
  });

  test('spans lie in bounds, in order, and do not overlap, over a corpus of real dorks', () => {
    for (const q of CORPUS) {
      let last = 0;
      for (const t of parseQuery(q).tokens) {
        expect(t.span.start).toBeGreaterThanOrEqual(last);
        expect(t.span.end).toBeGreaterThan(t.span.start);
        expect(t.span.end).toBeLessThanOrEqual(q.length);
        last = t.span.end;
      }
    }
  });

  test('never throws and keeps spans in bounds over 2000 generated strings', () => {
    let seed = 12345;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const pieces = ['a', ' ', ' ', '"', '(', ')', ':', '-', '|', 'OR', 'or', 'site', 'site:', 'intitle:"', '😀', 'שלום', '‮', '+', '*', '..', '\n'];
    for (let n = 0; n < 2000; n += 1) {
      const len = rand(60);
      let q = '';
      for (let k = 0; k < len; k += 1) q += pieces[rand(pieces.length)];
      const { tokens } = parseQuery(q);
      for (const t of tokens) {
        expect(t.span.start).toBeGreaterThanOrEqual(0);
        expect(t.span.end).toBeLessThanOrEqual(q.length);
        expect(t.span.end).toBeGreaterThan(t.span.start);
      }
    }
  });

  test('a 10 000 character input parses quickly', () => {
    const q = 'site:example.com "some phrase" -word OR '.repeat(260);
    expect(q.length).toBeGreaterThan(10_000);
    const started = performance.now();
    parseQuery(q);
    parseQuery('a'.repeat(10_000));
    parseQuery('"'.repeat(10_000));
    parseQuery('('.repeat(10_000));
    expect(performance.now() - started).toBeLessThan(200);
  });
});
