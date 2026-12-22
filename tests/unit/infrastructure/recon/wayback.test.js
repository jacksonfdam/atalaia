import { jest } from '@jest/globals';
import { SourceRateLimited } from '#app/infrastructure/recon/surface/sourceErrors.js';
import { parseCaptures, collect, kinds, MAX_URLS, MAX_PAGES } from '#app/infrastructure/recon/surface/wayback.js';

/**
 * Wayback CDX captures. Rows follow the CDX server README's documented shape
 * (output=json: a header row, then [original, timestamp, statuscode], every
 * value a string). It was NOT checked against a live response.
 */

const rules = [
    { ruleId: 'env-files', category: 'FILES_PASSWORDS', title: 'Exposed .env', severityHint: 'CRITICAL', tests: [{ ext: ['env'] }] },
    { ruleId: 'sql-dump', category: 'FILES_JUICY_INFO', title: 'SQL dump', severityHint: 'HIGH', tests: [{ ext: ['sql'] }] },
    { ruleId: 'admin', category: 'LOGIN_PORTALS', title: 'Admin', severityHint: 'LOW', tests: [{ inurl: ['admin'] }] },
];
const row = (original, timestamp = '20190203040506', status = '200') => [original, timestamp, status];
const byKind = (items, kind) => items.filter(i => i.kind === kind);

describe('kinds', () => {
    test('reports the two archived kinds', () => expect(kinds).toEqual(['archived_host', 'archived_url']));
});

describe('parseCaptures: hosts', () => {
    test('one item per in-scope host with its earliest capture date; apex, other domains and garbage dropped', () => {
        const { items } = parseCaptures('acme.com', [
            row('http://OLD.acme.com/index.html', '20210101000000'),
            row('https://old.acme.com/a', '20180506000000'),
            row('http://acme.com/'),
            row('http://acme.com.evil.com/'),
            row('http://evil.com/x'),
            row('not a url'),
            row('ftp://ftp.acme.com/file'),
            row('http://bad_host.acme.com/'),
            row('http://user@creds.acme.com/'),
            row('http://old.acme.com/', 'garbage'),
        ], { rules });
        expect(byKind(items, 'archived_host')).toEqual([{ kind: 'archived_host', value: 'old.acme.com', details: { firstCaptured: '2018-05-06' } }]);
    });

    test('an in-scope host with a port is stored without it', () => {
        const { items } = parseCaptures('acme.com', [row('http://old.acme.com:8080/')], { rules });
        expect(byKind(items, 'archived_host').map(i => i.value)).toEqual(['old.acme.com']);
    });
});

describe('parseCaptures: URLs', () => {
    test('a rule hit stores scheme://host/path with the rule, the first capture date and its timestamp', () => {
        const { items } = parseCaptures('acme.com', [
            row('https://www.acme.com/app/.env', '20200101120000'),
            row('https://www.acme.com/app/.env', '20190203040506'),
            row('https://www.acme.com/readme.txt'),
        ], { rules });
        expect(byKind(items, 'archived_url')).toEqual([{
            kind: 'archived_url',
            value: 'https://www.acme.com/app/.env',
            details: { category: 'FILES_PASSWORDS', title: 'Exposed .env', severityHint: 'CRITICAL', ruleId: 'env-files', firstCaptured: '2019-02-03', timestamp: '20190203040506' },
        }]);
    });

    test('the apex is in scope for a URL (not a "forgotten host"), another domain is not', () => {
        const { items } = parseCaptures('acme.com', [row('https://acme.com/.env'), row('https://evil.com/.env')], { rules });
        expect(byKind(items, 'archived_url').map(i => i.value)).toEqual(['https://acme.com/.env']);
        expect(byKind(items, 'archived_host')).toEqual([]);
    });

    test('NO SECRET SURVIVES: query strings, fragments, userinfo and ports never reach an item', () => {
        const { items } = parseCaptures('acme.com', [
            row('https://www.acme.com/.env?token=SECRETTOKEN&session=abc#fragmentsecret'),
            row('https://user:hunter2@www.acme.com/dump.sql'),
            row('http://www.acme.com:8080/backup.sql?key=APIKEY123'),
        ], { rules });
        const json = JSON.stringify(items);
        for (const leaked of ['SECRETTOKEN', 'session', 'fragmentsecret', 'hunter2', 'user:', 'APIKEY123', '?', '#', ':8080']) expect(json).not.toContain(leaked);
        expect(byKind(items, 'archived_url').map(i => i.value).sort()).toEqual(['http://www.acme.com/backup.sql', 'https://www.acme.com/.env']);
    });

    test('the first matching rule by severity wins', () => {
        const both = [...rules, { ruleId: 'x', category: 'C', title: 'any sql', severityHint: 'LOW', tests: [{ inurl: ['dump'] }] }];
        const { items } = parseCaptures('acme.com', [row('https://a.acme.com/dump.sql')], { rules: both });
        expect(byKind(items, 'archived_url')[0].details.ruleId).toBe('sql-dump');
    });

    test('the cap keeps the highest severity first and flags truncation', () => {
        const rows = [
            ...Array.from({ length: MAX_URLS }, (_, i) => row(`https://a.acme.com/admin${i}/x`)),
            row('https://a.acme.com/.env'),
        ];
        const result = parseCaptures('acme.com', rows, { rules });
        const urls = byKind(result.items, 'archived_url');
        expect(urls).toHaveLength(MAX_URLS);
        expect(urls.some(u => u.value === 'https://a.acme.com/.env')).toBe(true);
        expect(result.truncatedUrls).toBe(true);
    });
});

describe('collect', () => {
    const asset = { value: 'acme.com' };
    const sleep = jest.fn(async () => {});
    const header = ['original', 'timestamp', 'statuscode'];
    const page = (rows, key = null, status = 200, retryAfter = null) => ({
        status,
        retryAfter,
        body: status === 200 ? [header, ...rows, ...(key ? [[], [key]] : [])] : null,
    });

    beforeEach(() => sleep.mockClear());

    test('asks the CDX for the whole domain, collapsed, 2xx/3xx only, and returns hosts and URLs', async () => {
        const fetchPage = jest.fn(async () => page([row('http://old.acme.com/.env')]));
        const result = await collect(asset, { fetchPage, rules, sleep });
        const url = new URL(fetchPage.mock.calls[0][0]);
        expect(url.origin + url.pathname).toBe('https://web.archive.org/cdx/search/cdx');
        expect(url.searchParams.get('url')).toBe('acme.com');
        expect(url.searchParams.get('matchType')).toBe('domain');
        expect(url.searchParams.get('output')).toBe('json');
        expect(url.searchParams.get('collapse')).toBe('urlkey');
        expect(url.searchParams.get('filter')).toBe('statuscode:[23]..');
        expect(url.searchParams.get('showResumeKey')).toBe('true');
        expect(result.items.map(i => i.kind).sort()).toEqual(['archived_host', 'archived_url']);
        expect(result.truncated).toEqual([]);
    });

    test('continues with the resume key, sleeps between pages, and stops when no key comes back', async () => {
        const fetchPage = jest.fn()
            .mockResolvedValueOnce(page([row('http://a.acme.com/')], 'KEY1'))
            .mockResolvedValueOnce(page([row('http://b.acme.com/')]));
        const result = await collect(asset, { fetchPage, rules, sleep });
        expect(new URL(fetchPage.mock.calls[1][0]).searchParams.get('resumeKey')).toBe('KEY1');
        expect(sleep).toHaveBeenCalledTimes(1);
        expect(byKind(result.items, 'archived_host').map(i => i.value)).toEqual(['a.acme.com', 'b.acme.com']);
    });

    test('hitting the page cap is truncation, not failure, and keeps what was read', async () => {
        const fetchPage = jest.fn(async () => page([row('http://a.acme.com/')], 'MORE'));
        const result = await collect(asset, { fetchPage, rules, sleep });
        expect(fetchPage).toHaveBeenCalledTimes(MAX_PAGES);
        expect(result.truncated).toContain('captures');
        expect(result.items.length).toBeGreaterThan(0);
    });

    test('an empty result is an empty answer', async () => {
        const result = await collect(asset, { fetchPage: async () => ({ status: 200, retryAfter: null, body: [] }), rules, sleep });
        expect(result).toEqual({ items: [], truncated: [] });
    });

    test('429, or Retry-After on any error, is SourceRateLimited with seconds; a plain 503 is a plain failure', async () => {
        const limited = await collect(asset, { fetchPage: async () => page([], null, 429, '30'), rules, sleep }).catch(e => e);
        expect(limited).toBeInstanceOf(SourceRateLimited);
        expect(limited.retryAfterSeconds).toBe(30);
        const retry = await collect(asset, { fetchPage: async () => page([], null, 503, '5'), rules, sleep }).catch(e => e);
        expect(retry).toBeInstanceOf(SourceRateLimited);
        const plain = await collect(asset, { fetchPage: async () => page([], null, 503), rules, sleep }).catch(e => e);
        expect(plain).toBeInstanceOf(Error);
        expect(plain).not.toBeInstanceOf(SourceRateLimited);
        expect(plain.message).toMatch(/503/);
    });

    test('a body that is not an array of arrays fails the source', async () => {
        for (const body of [{ error: 'x' }, 'text', [['original'], 'oops']]) {
            await expect(collect(asset, { fetchPage: async () => ({ status: 200, retryAfter: null, body }), rules, sleep })).rejects.toThrow(/unexpected/i);
        }
    });

    test('a failing later page fails the whole domain with no partial items', async () => {
        const fetchPage = jest.fn()
            .mockResolvedValueOnce(page([row('http://a.acme.com/')], 'KEY1'))
            .mockResolvedValueOnce(page([], null, 500));
        await expect(collect(asset, { fetchPage, rules, sleep })).rejects.toThrow(/500/);
    });
});

describe('parseCaptures: what a path can still carry (final review)', () => {
    test('path parameters and an encoded query never survive, and do not hide the extension', () => {
        const { items } = parseCaptures('acme.com', [
            row('https://acme.com/admin/login.do;jsessionid=5F2ASECRET'),
            row('https://acme.com/admin/config.php%3Ftoken=ENCODEDSECRET'),
            row('https://acme.com/admin/x%23fragsecret'),
            row('https://acme.com/backup.sql;jsessionid=SESSIONX'),
        ], { rules });
        const json = JSON.stringify(items);
        for (const leaked of ['5F2ASECRET', 'ENCODEDSECRET', 'fragsecret', 'SESSIONX', 'jsessionid', ';']) expect(json).not.toContain(leaked);
        const values = byKind(items, 'archived_url').map(i => i.value).sort();
        expect(values).toContain('https://acme.com/backup.sql');
        expect(values).toContain('https://acme.com/admin/login.do');
    });

    test('an over-long URL is dropped rather than stored (it would break the unique index and fail the run)', () => {
        const { items } = parseCaptures('acme.com', [
            row(`https://acme.com/admin/${'A'.repeat(3000)}`),
            row('https://acme.com/admin/ok'),
        ], { rules });
        expect(byKind(items, 'archived_url').map(i => i.value)).toEqual(['https://acme.com/admin/ok']);
    });
});
