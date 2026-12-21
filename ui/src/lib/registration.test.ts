import { describe, expect, test } from 'vitest';
import { daysUntil, unavailableOf } from './registration';

describe('daysUntil', () => {
  const now = new Date('2026-12-20T15:30:00Z');
  test('counts whole days from today, negative once past', () => {
    expect(daysUntil('2027-01-05', now)).toBe(16);
    expect(daysUntil('2026-12-20', now)).toBe(0);
    expect(daysUntil('2026-12-17', now)).toBe(-3);
  });
  test('anything that is not a YYYY-MM-DD date is null', () => {
    for (const bad of ['', 'soon', '2027-1-5', '2027-13-45', '2027-01-05T00:00:00Z']) expect(daysUntil(bad, now)).toBeNull();
  });
});

describe('unavailableOf', () => {
  test('keeps well-formed entries only', () => {
    const entry = { domain: 'acme.com', source: 'rdap', kind: 'expiry', reason: 'no record' };
    expect(unavailableOf({ unavailable: [entry, null, { domain: 1 }, 'x'] })).toEqual([entry]);
  });
  test('a missing or non-array summary field is empty', () => {
    expect(unavailableOf(undefined)).toEqual([]);
    expect(unavailableOf({})).toEqual([]);
    expect(unavailableOf({ unavailable: 'nope' })).toEqual([]);
  });
});
