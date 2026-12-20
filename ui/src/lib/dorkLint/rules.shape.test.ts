import { describe, expect, test } from 'vitest';
import { CORPUS } from './corpus';
import { parseQuery } from './parse';
import { applyFix, runRules, type Finding } from './rules';

const lintText = (q: string): Finding[] => runRules(parseQuery(q));
const ids = (q: string) => lintText(q).map(f => f.ruleId);
const fixed = (q: string, ruleId: string) => {
  const f = lintText(q).find(x => x.ruleId === ruleId);
  return f?.fix ? applyFix(q, f.fix) : undefined;
};

describe('space-after-colon', () => {
  test('flags a known operator followed by a space and joins it on fix', () => {
    expect(ids('site: example.com')).toContain('space-after-colon');
    expect(fixed('site: example.com', 'space-after-colon')).toBe('site:example.com');
    expect(fixed('a intitle: "index of" b', 'space-after-colon')).toBe('a intitle:"index of" b');
  });
  test('reports but does not fix when the next token is negated', () => {
    expect(ids('site: -x')).toContain('space-after-colon');
    expect(fixed('site: -x', 'space-after-colon')).toBeUndefined();
  });
  test.each(['site:example.com', 'note: remember this', 'site:', '"site: x"'])('%s does not trigger', q => {
    expect(ids(q)).not.toContain('space-after-colon');
  });
});

describe('lowercase-or', () => {
  test('flags or, Or and fixes to OR', () => {
    expect(ids('a or b')).toContain('lowercase-or');
    expect(ids('a Or b')).toContain('lowercase-or');
    expect(fixed('password or secret', 'lowercase-or')).toBe('password OR secret');
  });
  test.each(['a OR b', 'a | b', '"to be or not"', 'ORACLE', 'color'])('%s does not trigger', q => {
    expect(ids(q)).not.toContain('lowercase-or');
  });
});

describe('unquoted-multiword-value', () => {
  test('flags a value followed by a function word, suggests quoting, no auto fix', () => {
    const q = 'intitle:index of site:x.com';
    const f = lintText(q).find(x => x.ruleId === 'unquoted-multiword-value')!;
    expect(f).toBeDefined();
    expect(q.slice(f.span.start, f.span.end)).toBe('intitle:index of');
    expect(f.message).toContain('intitle:"index of"');
    expect(f.fix).toBeUndefined();
    expect(ids('inurl:admin for login')).toContain('unquoted-multiword-value');
  });
  test.each([
    'intitle:"index of"', 'intitle:index -of', 'intitle:index OR of', 'inurl:admin password',
    'intitle:index', 'site:example.com of', 'allintitle:index of',
  ])('%s does not trigger', q => {
    expect(ids(q)).not.toContain('unquoted-multiword-value');
  });
});

describe('bad-date', () => {
  test('flags undocumented shapes and fixes the unambiguous ones', () => {
    expect(ids('after:2020/1/1')).toContain('bad-date');
    expect(fixed('after:2020/1/1 x', 'bad-date')).toBe('after:2020-01-01 x');
    expect(fixed('before:2020.12.31', 'bad-date')).toBe('before:2020-12-31');
    expect(ids('after:yesterday')).toContain('bad-date');
    expect(fixed('after:yesterday', 'bad-date')).toBeUndefined();
    expect(ids('before:2024-06')).toContain('bad-date');
  });
  test.each(['after:2020', 'after:2020-01-01', 'before:2025/11/01', 'after:', '"after:x"', 'afterlife:x'])('%s does not trigger', q => {
    expect(ids(q)).not.toContain('bad-date');
  });
});

describe('unclosed-quote', () => {
  test('flags a phrase or operator value with no closing quote and closes it on fix', () => {
    expect(ids('a "index of')).toContain('unclosed-quote');
    expect(fixed('a "index of', 'unclosed-quote')).toBe('a "index of"');
    expect(fixed('intitle:"index of', 'unclosed-quote')).toBe('intitle:"index of"');
  });
  test.each(['"index of"', 'intitle:"index of"', 'a b'])('%s does not trigger', q => {
    expect(ids(q)).not.toContain('unclosed-quote');
  });
});

describe('claims Google does not support are not made', () => {
  test.each([
    'site:https://example.com', 'site:https://example.com/docs/', 'filetype:.pdf', 'site:a.com site:b.com',
    'site:a.com -site:a.com', 'a AND b', 'a - b', '(a OR b',
  ])('%s produces no finding that it returns nothing', q => {
    for (const f of lintText(q)) expect(f.certainty === 'certain' && /nothing/i.test(f.message)).toBe(false);
    expect(ids(q)).not.toEqual(expect.arrayContaining(['contradiction']));
  });
  test('site: with a scheme is documented as working, so nothing is said about it', () => {
    expect(lintText('site:https://example.com/docs/')).toEqual([]);
  });
});

describe('zero-findings corpus', () => {
  test.each(CORPUS)('%s', q => {
    expect(lintText(q)).toEqual([]);
  });
});
