import { describe, expect, test } from 'vitest';
import { OPERATORS, operatorByName } from './operators';

const STATUSES = ['DOCUMENTED', 'UNDOCUMENTED', 'UNRELIABLE', 'DEGRADED', 'RETIRED'];

describe('the operator table', () => {
  test('has the 22 tracked operators, each with a known status', () => {
    expect(OPERATORS).toHaveLength(22);
    for (const o of OPERATORS) expect(STATUSES).toContain(o.status);
  });

  test('looks an operator up by name, case-insensitively', () => {
    expect(operatorByName('SITE')?.op).toBe('site:');
    expect(operatorByName('cache')?.status).toBe('RETIRED');
    expect(operatorByName('nope')).toBeUndefined();
  });

  test.each(['site', 'filetype', 'before', 'after'])('%s is documented', name => {
    expect(operatorByName(name)?.status).toBe('DOCUMENTED');
  });
});
