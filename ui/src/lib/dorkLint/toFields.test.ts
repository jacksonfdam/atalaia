import { describe, expect, test } from 'vitest';
import { CORPUS } from './corpus';
import { buildQuery, EMPTY, FILETYPES, type FieldState } from './fields';
import { lint } from './index';
import { parseQuery } from './parse';
import { toFields } from './toFields';

const load = (q: string) => toFields(parseQuery(q));
/** Token texts, order ignored; `filetype:` and `ext:` are the one pair loading may swap (the spec's alias rule). */
const slices = (q: string) =>
  parseQuery(q).tokens.map(t => q.slice(t.span.start, t.span.end).replace(/^filetype:/, 'ext:')).sort();

describe('toFields: what maps to a field', () => {
  test('single operators land in their own field, as written', () => {
    const { fields, leftover } = load('site:example.com intitle:"index of" inurl:admin intext:secret ext:bak after:2024-01-01 before:2026-09-01');
    expect(fields).toMatchObject({
      site: 'example.com', intitle: 'index of', inurl: 'admin', intext: 'secret', ext: 'bak', after: '2024-01-01', before: '2026-09-01',
    });
    expect(leftover).toEqual([]);
  });

  test('filetype goes to its list when it is in it, and to the free-text ext field when it is not', () => {
    expect(load('filetype:pdf').fields).toMatchObject({ filetype: 'pdf', ext: '' });
    expect(load('filetype:rtf').fields).toMatchObject({ filetype: '', ext: 'rtf' });
    expect(FILETYPES).not.toContain('rtf');
  });

  test('one phrase goes to phrase; negated plain words go to exclude; other words to terms', () => {
    const { fields } = load('"internal use only" -draft -sample annual report');
    expect(fields).toMatchObject({ phrase: 'internal use only', exclude: 'draft sample', terms: 'annual report' });
  });

  test('a parenthesised OR list of two or more goes to anyOf', () => {
    expect(load('(password OR secret OR token)').fields.anyOf).toBe('password, secret, token');
    expect(load('("api key" OR token)').fields.anyOf).toBe('api key, token');
  });

  test('a group written with | stays as written, because the builder would write OR', () => {
    const r = load('(a | b)');
    expect(r.fields.anyOf).toBe('');
    expect(r.fields.terms).toBe('(a | b)');
  });

  test('a date written the way the operator typed it is not rewritten', () => {
    const { fields } = load('after:2020/1/1');
    expect(fields.after).toBe('2020/1/1');
  });
});

describe('toFields: what stays as free text, verbatim, with a reason', () => {
  const kept = (q: string) => {
    const r = load(q);
    return { terms: r.fields.terms, reasons: r.leftover.map(l => l.reason), texts: r.leftover.map(l => l.text) };
  };

  test('a repeated operator keeps the second one', () => {
    const k = kept('site:a.com site:b.com');
    expect(k.texts).toEqual(['site:b.com']);
    expect(k.terms).toContain('site:b.com');
  });

  test.each([
    ['-site:x.com', 'negated'],
    ['allintitle:index of', 'allin'],
    ['site:', 'nothing usable'],
    ['"unclosed phrase', 'quote'],
    ['(site:a.com OR site:b.com)', 'group'],
    ['(solo)', 'group'],
    ['a OR b', 'OR'],
    ['a | b', 'OR'],
    ['a AND b', 'AND'],
  ])('%s is kept as written (%s)', (q, hint) => {
    const r = load(q);
    expect(r.leftover.length).toBeGreaterThan(0);
    expect(r.leftover.some(l => l.reason.toLowerCase().includes(hint.toLowerCase()))).toBe(true);
    for (const l of r.leftover) expect(r.fields.terms).toContain(l.text);
  });

  test('a token next to OR is not pulled out of the alternative', () => {
    const r = load('filetype:pdf OR filetype:doc confidential');
    expect(r.fields.filetype).toBe('');
    expect(r.fields.terms).toBe('filetype:pdf OR filetype:doc confidential');
  });

  test('an unclosed quote keeps the whole query as written, so it cannot swallow what the builder writes after it', () => {
    for (const q of ['a or "admin', '-draft "admin', 'intext:secret "admin', '"p q" x "unclosed']) {
      const r = load(q);
      expect(r.leftover[0].reason).toMatch(/quote/);
      expect(r.fields).toEqual({ ...EMPTY, terms: q });
      expect(buildQuery(r.fields)).toBe(q);
    }
  });

  test('a negated group stays whole: -(a OR b) is never turned into "- (a OR b)"', () => {
    const q = 'site:example.com -(inurl:blog OR inurl:news) password';
    const r = load(q);
    expect(buildQuery(r.fields)).toContain('-(inurl:blog OR inurl:news)');
    expect(r.leftover.map(l => l.text)).toContain('-(inurl:blog OR inurl:news)');
    const r2 = load('-(a OR b) x');
    expect(r2.fields.anyOf).toBe('');
    expect(buildQuery(r2.fields)).toBe('-(a OR b) x');
  });

  test('a group beside an OR is not pulled into anyOf', () => {
    expect(load('(a OR b) OR c').fields.anyOf).toBe('');
    expect(buildQuery(load('(a OR b) OR c').fields)).toBe('(a OR b) OR c');
    expect(buildQuery(load('a OR (b OR c) "p q" intext:z').fields)).toContain('a OR (b OR c)');
    expect(load('a OR (b OR c) "p q"').fields.anyOf).toBe('');
  });

  test('a minus followed by a space keeps the token after it, so the minus does not attach to something else', () => {
    expect(buildQuery(load('x - "a b" y').fields)).toBe('x - "a b" y');
  });

  test('+term, *, AROUND(n) and 2020..2024 stay in terms as written', () => {
    expect(load('+secret * AROUND(3) 2020..2024').fields.terms).toBe('+secret * AROUND(3) 2020..2024');
  });

  test('a case or shape the field would change stays as written', () => {
    expect(load('SITE:Example.com').fields.site).toBe('');
    expect(load('SITE:Example.com').fields.terms).toBe('SITE:Example.com');
    expect(load('ext:.bak').fields.ext).toBe('');
  });
});

describe('toFields: nothing is lost', () => {
  test.each(CORPUS)('%s', q => {
    const r = load(q);
    const rebuilt = buildQuery(r.fields);
    expect(slices(rebuilt)).toEqual(slices(q));
  });

  test('reordered says so when the builder would write the query in a different order', () => {
    expect(load('inurl:admin site:a.com').reordered).toBe(true);
    expect(load('site:a.com inurl:admin').reordered).toBe(false);
    expect(load('filetype:rtf').reordered).toBe(true);
  });

  test('an empty query loads as the empty builder', () => {
    expect(load('')).toEqual({ fields: EMPTY, leftover: [], reordered: false });
  });
});

/**
 * Round trip, on the canonical domain only: `terms` and `exclude` are plain
 * words (no operators, quotes, OR, parentheses), `anyOf` has 0 or at least two
 * plain items, every other field holds a plain value from a small pool. There
 * the builder's output loads back into exactly the fields that made it.
 * Outside that domain the loader keeps text as written instead (tests above).
 */
describe('round trip on the canonical domain', () => {
  let seed = 4242;
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const pick = <T,>(xs: readonly T[]) => xs[rand(xs.length)];
  const words = ['annual', 'report', 'password', 'secret', 'token', 'backup', 'invoice', 'internal'];
  const some = (min: number, max: number) => Array.from({ length: min + rand(max - min + 1) }, () => pick(words));
  const maybe = (v: string) => (rand(2) ? v : '');

  test('toFields(parse(buildQuery(f))) equals f for 1000 generated field sets', () => {
    for (let n = 0; n < 1000; n += 1) {
      const anyOfItems = rand(3) === 0 ? [] : [...new Set(some(2, 4))];
      const f: FieldState = {
        site: maybe(pick(['example.com', 'a.example.org', '*.example.com'])),
        terms: rand(2) ? some(1, 3).join(' ') : '',
        phrase: maybe(pick(['internal use only', 'confidential'])),
        filetype: maybe(pick(FILETYPES)),
        ext: maybe(pick(['bak', 'swp', 'old'])),
        anyOf: anyOfItems.length >= 2 ? anyOfItems.join(', ') : '',
        intitle: maybe(pick(['index of', 'login'])),
        inurl: maybe(pick(['admin', 'wp-content'])),
        intext: maybe(pick(['password', 'api key'])),
        exclude: rand(2) ? [...new Set(some(1, 3))].join(' ') : '',
        after: maybe('2024-01-01'),
        before: maybe('2026-09-01'),
      };
      const built = buildQuery(f);
      expect(toFields(parseQuery(built)).fields, built).toEqual(f);
    }
  });
});

describe('lint facade', () => {
  test('empty input has no findings and the corpus is clean', () => {
    expect(lint('').findings).toEqual([]);
    for (const q of CORPUS) expect(lint(q).findings, q).toEqual([]);
  });
  test('returns the parse it linted', () => {
    const r = lint('site: x.com cache:y');
    expect(r.parsed.source).toBe('site: x.com cache:y');
    expect(r.findings.map(f => f.ruleId).sort()).toEqual(['retired-operator', 'space-after-colon']);
  });
});
