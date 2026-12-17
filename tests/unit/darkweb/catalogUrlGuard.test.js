/**
 * Every web address that came from the catalog is a third party's suggestion.
 * Before the worker touches one it must be https, resolve only to public
 * addresses, and stay that way across redirects; onion addresses never go out
 * directly.
 */
import { test, expect, describe } from '@jest/globals';
import { isPublicAddress, checkClearwebUrl, guardedFetch } from '#app/infrastructure/darkweb/catalogUrlGuard.js';

const lookupTo = address => async () => [{ address, family: address.includes(':') ? 6 : 4 }];

describe('isPublicAddress', () => {
    test.each([
        '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.2', '169.254.169.254', '100.64.0.1',
        '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:10.0.0.1',
    ])('%s is not public', ip => expect(isPublicAddress(ip)).toBe(false));

    test.each(['93.184.216.34', '1.1.1.1', '2606:4700::1111'])('%s is public', ip => expect(isPublicAddress(ip)).toBe(true));
});

describe('checkClearwebUrl', () => {
    test('http is refused', async () => {
        expect(await checkClearwebUrl('http://feed.example', { lookup: lookupTo('1.1.1.1') })).toEqual({ ok: false, reason: expect.stringMatching(/https/) });
    });

    test.each(['https://169.254.169.254/', 'https://10.1.2.3/', 'https://[::1]/', 'https://100.64.0.1/'])('a literal private address %s is refused', async url => {
        expect((await checkClearwebUrl(url, { lookup: lookupTo('1.1.1.1') })).ok).toBe(false);
    });

    test('localhost is refused without asking DNS', async () => {
        expect((await checkClearwebUrl('https://localhost/', { lookup: lookupTo('1.1.1.1') })).ok).toBe(false);
    });

    test('a name that resolves to a private address is refused', async () => {
        expect(await checkClearwebUrl('https://feed.example/', { lookup: lookupTo('192.168.1.2') })).toEqual({ ok: false, reason: expect.stringMatching(/private|internal/) });
    });

    test('an onion address is refused with a reason that points at Tor', async () => {
        expect(await checkClearwebUrl('http://abc.onion/x')).toEqual({ ok: false, reason: expect.stringMatching(/Tor/) });
    });

    test('a public https address passes', async () => {
        expect(await checkClearwebUrl('https://feed.example/rss', { lookup: lookupTo('93.184.216.34') })).toEqual({ ok: true });
    });

    test('garbage is refused', async () => {
        expect((await checkClearwebUrl('not a url')).ok).toBe(false);
    });
});

describe('guardedFetch', () => {
    const publicLookup = lookupTo('93.184.216.34');

    test('returns the body of a plain answer', async () => {
        const transport = async () => ({ status: 200, headers: { 'content-type': 'text/xml' }, body: '<rss/>' });
        expect(await guardedFetch('https://feed.example/rss', { transport, lookup: publicLookup })).toEqual({ status: 200, contentType: 'text/xml', body: '<rss/>' });
    });

    test('follows a redirect to another public https address', async () => {
        const calls = [];
        const transport = async url => {
            calls.push(url);
            return calls.length === 1
                ? { status: 302, headers: { location: 'https://cdn.example/rss' }, body: '' }
                : { status: 200, headers: { 'content-type': 'text/xml' }, body: 'ok' };
        };
        const res = await guardedFetch('https://feed.example/rss', { transport, lookup: publicLookup });
        expect(res.body).toBe('ok');
        expect(calls).toEqual(['https://feed.example/rss', 'https://cdn.example/rss']);
    });

    test('refuses a redirect to a private address', async () => {
        const transport = async () => ({ status: 302, headers: { location: 'https://10.0.0.5/' }, body: '' });
        await expect(guardedFetch('https://feed.example/rss', { transport, lookup: publicLookup })).rejects.toThrow(/refused/i);
    });

    test('refuses a redirect to http', async () => {
        const transport = async () => ({ status: 301, headers: { location: 'http://feed.example/rss' }, body: '' });
        await expect(guardedFetch('https://feed.example/rss', { transport, lookup: publicLookup })).rejects.toThrow(/refused/i);
    });

    test('stops after three redirects', async () => {
        let n = 0;
        const transport = async () => ({ status: 302, headers: { location: `https://feed.example/${++n}` }, body: '' });
        await expect(guardedFetch('https://feed.example/0', { transport, lookup: publicLookup })).rejects.toThrow(/redirects/i);
    });

    test('refuses the first address too', async () => {
        const transport = async () => { throw new Error('should not be called'); };
        await expect(guardedFetch('https://10.0.0.5/', { transport, lookup: publicLookup })).rejects.toThrow(/refused/i);
    });
});
