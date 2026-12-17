/**
 * Searching the onion engines: result links unwrapped and filtered, engines
 * reported one by one, and nothing a failing engine does stops the others.
 */
import { jest, test, expect, describe } from '@jest/globals';
import { extractResults, searchOnion, ahmiaClearwebSearch, isAbuseMaterial } from '#app/infrastructure/darkweb/searchOnion.js';

const ENGINE = 'iy3544gmoeclh5de6gez2256v6pjh4omhpqdh2wpeeppjtvqmjhkfwad.onion';
const A = 'http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion';
const B = 'http://bbcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion';

describe('extractResults', () => {
    const html = `
        <a href="/redirect?url=${encodeURIComponent(`${A}/x`)}&ref=1">Acme leak index</a>
        <a href="http://${ENGINE}/torgle/?query=next">Next page</a>
        <a href="https://example.com/clear">Clearweb thing</a>
        <a href="${A}/x?utm_source=engine">Acme leak index again</a>
        <a href="${B}/">Other market</a>`;

    test('unwraps redirects, drops the engine itself and clearweb links, dedupes', () => {
        expect(extractResults(html, ENGINE)).toEqual([
            { url: `${A}/x`, title: 'Acme leak index', snippet: '' },
            { url: `${B}/`, title: 'Other market', snippet: '' },
        ]);
    });

    test('drops a result whose title or link names child abuse material', () => {
        expect(extractResults(`<a href="${A}/p">pthc archive</a>`, ENGINE)).toEqual([]);
        expect(isAbuseMaterial({ title: 'Acme database dump', url: `${A}/` })).toBe(false);
    });

    test('reads the description beside a result as its snippet', () => {
        const page = `
            <div class="r"><a href="${A}/x">Leak forum</a><p>Fresh dump of acme customers</p></div>
            <div class="r"><a href="${B}/">Other market</a><p>Cards and logs, updated daily</p></div>`;
        expect(extractResults(page, ENGINE).map(r => r.snippet)).toEqual([
            'Fresh dump of acme customers',
            'Cards and logs, updated daily',
        ]);
    });

    test('snippet is empty when the nearest container holds other results', () => {
        const page = `<ul><li><a href="${A}/x">Leak forum</a></li><li><a href="${B}/">Other market</a></li></ul>`;
        expect(extractResults(page, ENGINE).map(r => r.snippet)).toEqual(['', '']);
    });

    test('reads a table-row layout', () => {
        const page = `<table><tr><td><a href="${A}/x">Leak forum</a></td><td>desc</td></tr>
            <tr><td><a href="${B}/">Other</a></td><td>more</td></tr></table>`;
        expect(extractResults(page, ENGINE).map(r => r.snippet)).toEqual(['desc', 'more']);
    });

    test('the address printed beside a result is not part of its snippet', () => {
        const page = `<div><a href="${A}/x">Leak forum</a><cite>${A}/x</cite><p>dump</p></div>`;
        expect(extractResults(page, ENGINE)[0].snippet).toBe('dump');
    });

    test('drops a result whose snippet names child abuse material', () => {
        const page = `<div><a href="${A}/x">Archive</a><p>jailbait collection</p></div>`;
        expect(extractResults(page, ENGINE)).toEqual([]);
        expect(isAbuseMaterial({ title: 'Archive', url: `${A}/x`, snippet: 'jailbait' })).toBe(true);
    });

    test('a page with thousands of links in one container is read in linear time', () => {
        const host = n => `http://${String(n).padStart(6, '0')}${'a'.repeat(50)}.onion/`;
        const page = `<div>${Array.from({ length: 5000 }, (_, i) => `<a href="${host(i)}">Result number ${i}</a>`).join('')}</div>`;
        const started = Date.now();
        const out = extractResults(page, ENGINE);
        expect(Date.now() - started).toBeLessThan(2000);
        expect(out).toHaveLength(5000);
        expect(out.every(r => r.snippet === '')).toBe(true);
    });

    test('the abuse filter sees the snippet before it is masked or cut', () => {
        const masked = `<div><a href="${A}/x">Archive</a><p>jailbait-2024-videos-full-pack</p></div>`;
        expect(extractResults(masked, ENGINE)).toEqual([]);
        const late = `<div><a href="${A}/x">Archive</a><p>${'filler words '.repeat(40)} pthc</p></div>`;
        expect(extractResults(late, ENGINE)).toEqual([]);
    });

    test('a long description is cut to 300 characters', () => {
        const page = `<div><a href="${A}/x">Leak forum</a><p>${'word '.repeat(200)}</p></div>`;
        const [r] = extractResults(page, ENGINE);
        expect(r.snippet.length).toBeLessThanOrEqual(300);
        expect(r.snippet.endsWith('…')).toBe(true);
    });

    test('snippet is masked', () => {
        const page = `<div><a href="${A}/x">Leak forum</a><p>contact john@acme.com</p></div>`;
        expect(extractResults(page, ENGINE)[0].snippet).toBe('contact j•••@acme.com');
    });
});

describe('searchOnion', () => {
    const engines = [
        { name: 'Broken', host: 'broken.onion', queryTemplate: 'http://broken.onion/?q={query}' },
        { name: 'Quiet', host: 'quiet.onion', queryTemplate: 'http://quiet.onion/?q={query}' },
        { name: 'Torgle', host: ENGINE, queryTemplate: `http://${ENGINE}/torgle/?query={query}` },
    ];
    const fetchHtml = jest.fn(async url => {
        if (url.includes('broken')) throw new Error('timed out after 70000 ms');
        if (url.includes('quiet')) return '<p>No results</p>';
        return `<a href="${A}/x">Acme</a><a href="${B}/">Market</a>`;
    });

    test('a throwing engine is failed and an engine with no links is empty; neither throws', async () => {
        const out = await searchOnion('acme', { engines, fetchHtml, labelHosts: async () => ({ [new URL(B).hostname]: 'markets' }) });
        expect(out.engines).toEqual([
            { engine: 'Broken', status: 'failed', results: 0, error: 'timed out after 70000 ms' },
            { engine: 'Quiet', status: 'empty', results: 0, error: '' },
            { engine: 'Torgle', status: 'ok', results: 2, error: '' },
        ]);
        expect(out.results).toEqual([
            { url: `${A}/x`, title: 'Acme', snippet: '', engine: 'Torgle', hostLabel: null },
            { url: `${B}/`, title: 'Market', snippet: '', engine: 'Torgle', hostLabel: 'markets' },
        ]);
    });

    test('the same page from two engines is one result', async () => {
        const two = [engines[2], { ...engines[2], name: 'Copy' }];
        const out = await searchOnion('acme', { engines: two, fetchHtml, labelHosts: async () => ({}) });
        expect(out.results).toHaveLength(2);
    });
});

describe('ahmiaClearwebSearch', () => {
    test('reads ahmia.fi through the guard and returns the same shape', async () => {
        const fetchPage = jest.fn(async () => ({ status: 200, contentType: 'text/html', body: `<li class="result"><h4><a href="/search/redirect?search_term=acme&redirect_url=${encodeURIComponent(`${A}/x`)}">Acme</a></h4></li>` }));
        const out = await ahmiaClearwebSearch('acme corp', { fetchPage, labelHosts: async () => ({}) });
        expect(fetchPage.mock.calls[0][0]).toBe('https://ahmia.fi/search/?q=acme+corp');
        expect(out).toEqual({ results: [{ url: `${A}/x`, title: 'Acme', snippet: '', engine: 'Ahmia (clearweb)', hostLabel: null }], engines: [{ engine: 'Ahmia (clearweb)', status: 'ok', results: 1, error: '' }] });
    });

    test('a page that is not a results page (Ahmia bounced to its home page) is failed, not ok', async () => {
        const home = `<form action="/search/"><input type="hidden" name="c43640" value="5e62f2"></form><a href="http://juhanurmihxlp77nkq76byazcldy2hlmovfu2epvl5ankdibsot4csyd.onion/">Ahmia onion</a>`;
        const out = await ahmiaClearwebSearch('acme', { fetchPage: async () => ({ status: 200, body: home }), labelHosts: async () => ({}) });
        expect(out.results).toEqual([]);
        expect(out.engines[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/not a results page/) });
    });

    test('a refused or failed fetch is a failed engine, not a throw', async () => {
        const out = await ahmiaClearwebSearch('acme', { fetchPage: async () => { throw new Error('HTTP 429'); }, labelHosts: async () => ({}) });
        expect(out).toEqual({ results: [], engines: [{ engine: 'Ahmia (clearweb)', status: 'failed', results: 0, error: 'HTTP 429' }] });
    });
});
