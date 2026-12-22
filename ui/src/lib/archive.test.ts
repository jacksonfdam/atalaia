import { describe, expect, test } from 'vitest';
import { archiveLink, groupByCategory, newInArchive, onlyInArchive, truncationOf } from './archive';
import type { SurfaceItem } from '../pages/recon/types';

const item = (over: Partial<SurfaceItem> & { details?: Record<string, unknown> }): SurfaceItem => ({
  id: 1, assetId: 1, kind: 'archived_url', value: 'https://acme.com/.env', source: 'wayback', details: {},
  firstSeenRunId: 1, lastSeenRunId: 1, firstSeenAt: '', lastSeenAt: '', removedAt: null, isNew: false, ...over,
});

describe('archiveLink', () => {
  test('links to the archived copy only for a 14-digit timestamp', () => {
    expect(archiveLink(item({ details: { timestamp: '20190203040506' } }))).toBe('https://web.archive.org/web/20190203040506/https://acme.com/.env');
    for (const bad of [undefined, '', '2019', '20190203040506x', 20190203040506]) expect(archiveLink(item({ details: { timestamp: bad } }))).toBeNull();
  });
  test('a host item has no link', () => {
    expect(archiveLink(item({ kind: 'archived_host', value: 'old.acme.com', details: { timestamp: '20190203040506' } }))).toBeNull();
  });
});

describe('onlyInArchive', () => {
  test('drops hosts that are current subdomains', () => {
    const hosts = [item({ kind: 'archived_host', value: 'old.acme.com' }), item({ id: 2, kind: 'archived_host', value: 'www.acme.com' })];
    const live = [item({ id: 3, kind: 'subdomain', value: 'www.acme.com' })];
    expect(onlyInArchive(hosts, live).map(h => h.value)).toEqual(['old.acme.com']);
  });
  test('trusts the server flag when the subdomain list was filtered to changes only', () => {
    const hosts = [item({ kind: 'archived_host', value: 'www.acme.com', alsoLive: true }), item({ id: 2, kind: 'archived_host', value: 'old.acme.com', alsoLive: false })];
    expect(onlyInArchive(hosts, []).map(h => h.value)).toEqual(['old.acme.com']);
  });
});

describe('groupByCategory', () => {
  test('orders groups, and items within them, by severity', () => {
    const urls = [
      item({ id: 1, value: 'https://a/admin', details: { category: 'LOGIN_PORTALS', severityHint: 'LOW' } }),
      item({ id: 2, value: 'https://a/.env', details: { category: 'FILES_PASSWORDS', severityHint: 'CRITICAL' } }),
      item({ id: 3, value: 'https://a/x.bak', details: { category: 'FILES_PASSWORDS', severityHint: 'HIGH' } }),
    ];
    const groups = groupByCategory(urls);
    expect(groups.map(g => g.category)).toEqual(['FILES_PASSWORDS', 'LOGIN_PORTALS']);
    expect(groups[0].items.map(i => i.value)).toEqual(['https://a/.env', 'https://a/x.bak']);
  });
  test('an item without a category goes under "Other"', () => {
    expect(groupByCategory([item({ details: {} })]).map(g => g.category)).toEqual(['Other']);
  });
});

describe('truncationOf', () => {
  const summary = { truncated: [{ domain: 'acme.com', source: 'wayback', what: 'urls' }, { domain: 'other.com', source: 'wayback', what: 'captures' }, { domain: 'acme.com', source: 'wayback', what: 'junk' }] };
  test('reads only the matching domain and known values', () => {
    expect(truncationOf(summary, 'acme.com')).toEqual(['urls']);
  });
  test('tolerates a missing or malformed summary', () => {
    expect(truncationOf(undefined, 'acme.com')).toEqual([]);
    expect(truncationOf({ truncated: 'x' }, 'acme.com')).toEqual([]);
  });
});

describe('newInArchive', () => {
  test('counts new archived URLs and new archived hosts that are not live', () => {
    const items = [
      item({ id: 1, isNew: true }),
      item({ id: 2, isNew: false }),
      item({ id: 3, kind: 'archived_host', value: 'old.acme.com', isNew: true }),
      item({ id: 4, kind: 'archived_host', value: 'www.acme.com', isNew: true, alsoLive: true }),
      item({ id: 5, kind: 'subdomain', value: 'api.acme.com', isNew: true }),
    ];
    expect(newInArchive(items)).toBe(2);
  });
  test('is zero when nothing archived is new', () => {
    expect(newInArchive([item({ isNew: false })])).toBe(0);
  });
});
