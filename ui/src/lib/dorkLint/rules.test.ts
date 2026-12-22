import { describe, expect, test } from 'vitest';
import { parseQuery } from './parse';
import { applyFix, runRules, RULES, RULES_REVIEWED, type Finding } from './rules';

const lintText = (q: string): Finding[] => runRules(parseQuery(q));
const ids = (q: string) => lintText(q).map(f => f.ruleId);
const slice = (q: string, f: Finding) => q.slice(f.span.start, f.span.end);

describe('rule registry', () => {
  test('every rule has an id, a source and a review date exists', () => {
    expect(RULES_REVIEWED).toMatch(/^\d{4}-\d{2}$/);
    const seen = new Set<string>();
    for (const r of RULES) {
      expect(r.id).toBeTruthy();
      expect(r.source.length).toBeGreaterThan(10);
      expect(seen.has(r.id)).toBe(false);
      seen.add(r.id);
    }
  });

  test('findings are sorted by position, then rule id, and every span is in bounds', () => {
    const q = 'cache:a.com intite:x +secret info:b.com';
    const found = lintText(q);
    expect(found.length).toBeGreaterThanOrEqual(4);
    for (let k = 0; k < found.length; k += 1) {
      expect(found[k].span.start).toBeGreaterThanOrEqual(0);
      expect(found[k].span.end).toBeLessThanOrEqual(q.length);
      if (k > 0) expect(found[k].span.start).toBeGreaterThanOrEqual(found[k - 1].span.start);
    }
  });

  test('applyFix replaces exactly the fix span', () => {
    expect(applyFix('abcdef', { label: 'x', span: { start: 1, end: 3 }, text: 'ZZ' })).toBe('aZZdef');
    expect(applyFix('abc', { label: 'x', span: { start: 3, end: 3 }, text: '!' })).toBe('abc!');
  });
});

describe('retired-operator', () => {
  test.each(['cache:example.com', 'link:example.com', '+password', 'site:a.com -link:b.com'])('%s triggers', q => {
    expect(ids(q)).toContain('retired-operator');
  });

  test.each(['"cache:"', '"+password"', 'c++', 'a+b', 'cache', 'caching:x'])('%s does not trigger', q => {
    expect(ids(q)).not.toContain('retired-operator');
  });

  test('is certain, an error, spans the token, and says it no longer works', () => {
    const q = 'site:a.com cache:b.com';
    const f = lintText(q).find(x => x.ruleId === 'retired-operator')!;
    expect(f).toMatchObject({ severity: 'error', certainty: 'certain' });
    expect(slice(q, f)).toBe('cache:b.com');
    expect(f.message).toMatch(/no longer works/i);
    expect(f.fix).toBeUndefined();
  });
});

describe('degraded-operator', () => {
  test.each(['info:example.com', 'related:example.com'])('%s triggers, likely', q => {
    const f = lintText(q).find(x => x.ruleId === 'degraded-operator')!;
    expect(f).toMatchObject({ severity: 'warn', certainty: 'likely' });
  });
  test('site: does not', () => expect(ids('site:example.com')).not.toContain('degraded-operator'));
});

describe('unknown-operator', () => {
  test('flags a typo and suggests the nearest operator, with a fix on the name', () => {
    const q = 'intite:admin site:a.com';
    const f = lintText(q).find(x => x.ruleId === 'unknown-operator')!;
    expect(slice(q, f)).toBe('intite:admin');
    expect(f.message).toMatch(/intitle/);
    expect(f.fix && applyFix(q, f.fix)).toBe('intitle:admin site:a.com');
  });

  test.each([
    'zzzzzz:x', 'file:pdf', 'date:2020', 'text:password', 'note: this', 'imagesize:500x400', 'src:example.com',
    'define:word', 'inf:example.com', 'relate:x', 'in:x', 'location:berlin', 'source:news',
  ])('%s is not called an unknown operator: nothing states it is searched as text, and no near miss exists', q => {
    expect(ids(q)).not.toContain('unknown-operator');
  });

  test('a near miss never suggests a degraded or retired operator', () => {
    expect(lintText('inf:x').some(f => f.fix?.text === 'info')).toBe(false);
  });

  test('the copy does not claim what Google does with the keyword', () => {
    const f = lintText('intite:admin').find(x => x.ruleId === 'unknown-operator')!;
    expect(f.message).not.toMatch(/searched as text/i);
  });

  test.each(['inurl:admin', 'site:*.example.com', 'allintitle:index', 'EXT:bak', '"foo:bar"', 'https://example.com', '12:30'])(
    '%s does not trigger',
    q => expect(ids(q)).not.toContain('unknown-operator'),
  );
});

describe('all-operator-mixed', () => {
  test('allintitle with another operator triggers', () => {
    const q = 'allintitle:x inurl:y';
    const f = lintText(q).find(x => x.ruleId === 'all-operator-mixed')!;
    expect(f).toMatchObject({ certainty: 'likely' });
    expect(slice(q, f)).toBe('allintitle:x');
  });
  test.each(['allintitle:index of', 'allintitle:index of -secret', 'intitle:x inurl:y'])('%s does not', q => {
    expect(ids(q)).not.toContain('all-operator-mixed');
  });
});
