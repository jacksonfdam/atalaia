/**
 * The Tor HTTP client: onion-only unless a call opts in, never off the onion
 * space by redirect, text only, size-capped, and always through the SOCKS
 * agent whatever proxy the environment names.
 */
import { jest, test, expect, describe, beforeEach, afterEach } from '@jest/globals';
import { SocksProxyAgent } from 'socks-proxy-agent';
import {
    torConfigured,
    torFetchText,
    torFetchHtml,
    torFetchFeed,
    torCheck,
    torHealth,
    TorNotConfiguredError,
    OnionOnlyError,
    RedirectRefusedError,
    BodyTooLargeError,
    NotTextError,
} from '#app/infrastructure/tor/torHttp.js';

const ONION = 'http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion/';
const html = body => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body });

beforeEach(() => { process.env.TOR_SOCKS_URL = 'socks5h://atalaia-tor:9050'; });
afterEach(() => { delete process.env.TOR_SOCKS_URL; delete process.env.HTTP_PROXY; });

describe('torHttp', () => {
    test('is configured only with TOR_SOCKS_URL', async () => {
        expect(torConfigured()).toBe(true);
        delete process.env.TOR_SOCKS_URL;
        expect(torConfigured()).toBe(false);
        await expect(torFetchText(ONION, { transport: jest.fn() })).rejects.toBeInstanceOf(TorNotConfiguredError);
    });

    test('refuses a clearweb address unless the call opts in', async () => {
        const transport = jest.fn(async () => html('<p>x</p>'));
        await expect(torFetchText('https://example.com', { transport })).rejects.toBeInstanceOf(OnionOnlyError);
        expect(transport).not.toHaveBeenCalled();
        await expect(torFetchText('https://example.com', { transport, allowClearweb: true })).resolves.toMatchObject({ text: 'x' });
    });

    test('returns the page as text with its title and final address', async () => {
        const transport = jest.fn(async () => html('<title>Leaks</title><img src=x><p>Acme listed</p>'));
        expect(await torFetchText(ONION, { transport })).toEqual({ status: 200, finalUrl: ONION, title: 'Leaks', text: 'Acme listed' });
    });

    test('a redirect off the onion space is refused; onion to onion is followed', async () => {
        const off = jest.fn(async () => ({ status: 302, headers: { location: 'https://example.com' }, body: '' }));
        await expect(torFetchText(ONION, { transport: off })).rejects.toBeInstanceOf(RedirectRefusedError);

        const other = 'http://zyxwvutsrqponmlkjihgfedcba765432zyxwvutsrqponmlkjihgfe.onion/landing';
        const on = jest.fn()
            .mockResolvedValueOnce({ status: 301, headers: { location: other }, body: '' })
            .mockResolvedValueOnce(html('<p>ok</p>'));
        expect(await torFetchText(ONION, { transport: on })).toMatchObject({ finalUrl: other, text: 'ok' });
    });

    test('more than three redirects is refused', async () => {
        const loop = jest.fn(async () => ({ status: 302, headers: { location: ONION }, body: '' }));
        await expect(torFetchText(ONION, { transport: loop })).rejects.toBeInstanceOf(RedirectRefusedError);
        expect(loop).toHaveBeenCalledTimes(4);
    });

    test('a non-2xx answer is a failure, not a page to read', async () => {
        for (const status of [403, 429, 503]) {
            const transport = jest.fn(async () => ({ ...html('<p>slow down</p>'), status }));
            await expect(torFetchText(ONION, { transport })).rejects.toThrow(new RegExp(String(status)));
        }
    });

    test('a non-text response is refused', async () => {
        const transport = jest.fn(async () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: 'PNG' }));
        await expect(torFetchText(ONION, { transport })).rejects.toBeInstanceOf(NotTextError);
    });

    test('the byte cap is handed to the transport, and its overflow surfaces as BodyTooLargeError', async () => {
        const transport = jest.fn(async (_url, { maxBytes }) => {
            if (3 * 1024 * 1024 > maxBytes) throw new BodyTooLargeError(maxBytes);
            return html('x');
        });
        await expect(torFetchText(ONION, { transport, maxBytes: 2 * 1024 * 1024 })).rejects.toBeInstanceOf(BodyTooLargeError);
    });

    test('always uses the SOCKS agent, whatever HTTP_PROXY says', async () => {
        process.env.HTTP_PROXY = 'http://corporate-proxy:3128';
        const transport = jest.fn(async () => html('<p>x</p>'));
        await torFetchText(ONION, { transport });
        const { agent } = transport.mock.calls[0][1];
        expect(agent).toBeInstanceOf(SocksProxyAgent);
        expect(agent.proxy).toMatchObject({ host: 'atalaia-tor', port: 9050 });
    });

    test('torFetchHtml returns sanitized markup for link extraction', async () => {
        const transport = jest.fn(async () => html('<a href="http://x.onion/a">a</a><script>1</script>'));
        const out = await torFetchHtml(ONION, { transport });
        expect(out).toContain('http://x.onion/a');
        expect(out).not.toContain('<script');
    });

    test('torCheck reports ok, unreachable and not configured', async () => {
        const yes = jest.fn(async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"IsTor":true,"IP":"1.2.3.4"}' }));
        expect(await torCheck({ transport: yes })).toBe('ok');
        expect(yes.mock.calls[0][0]).toBe('https://check.torproject.org/api/ip');
        expect(await torCheck({ transport: jest.fn(async () => { throw new Error('ECONNREFUSED'); }) })).toBe('unreachable');
        expect(await torCheck({ transport: jest.fn(async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"IsTor":false}' })) })).toBe('unreachable');
        delete process.env.TOR_SOCKS_URL;
        expect(await torCheck()).toBe('not_configured');
    });

    test('torHealth answers from a cache, checking in the background', async () => {
        let resolveCheck;
        const check = jest.fn(() => new Promise(r => { resolveCheck = r; }));
        expect(torHealth({ check, now: 0 })).toBe('checking');
        expect(torHealth({ check, now: 1000 })).toBe('checking');
        expect(check).toHaveBeenCalledTimes(1);
        resolveCheck('ok');
        await new Promise(r => setImmediate(r));
        expect(torHealth({ check, now: 2000 })).toBe('ok');
        expect(check).toHaveBeenCalledTimes(1);
        torHealth({ check, now: 2000 + 6 * 60 * 1000 });
        expect(check).toHaveBeenCalledTimes(2);
        delete process.env.TOR_SOCKS_URL;
        expect(torHealth({ check, now: 0 })).toBe('not_configured');
    });

    test('torFetchFeed returns the feed body as-is, for XML only', async () => {
        const xml = '<?xml version="1.0"?><rss><channel></channel></rss>';
        const ok = jest.fn(async () => ({ status: 200, headers: { 'content-type': 'application/rss+xml' }, body: xml }));
        expect(await torFetchFeed(ONION, { transport: ok })).toBe(xml);
        const page = jest.fn(async () => html('<p>not a feed</p>'));
        await expect(torFetchFeed(ONION, { transport: page })).rejects.toBeInstanceOf(NotTextError);
    });
});

