import http from 'node:http';
import { jest } from '@jest/globals';
import { createProbe, defaultRequest, isPublicAddress } from '#app/infrastructure/recon/checks/httpProbe.js';

const provider = { service: 'Bitbucket', suffix: 'bitbucket.io', proof: 'http', signature: 'Repository not found' };
const lookupOf = (...addresses) => async () => addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));

describe('isPublicAddress', () => {
    test.each([
        ['10.0.0.5', false], ['127.0.0.1', false], ['169.254.169.254', false], ['192.168.1.1', false],
        ['172.16.0.1', false], ['100.64.0.1', false], ['0.0.0.0', false], ['224.0.0.1', false],
        ['::1', false], ['::', false], ['fe80::1', false], ['fd12:3456::1', false], ['::ffff:10.0.0.1', false],
        ['64:ff9b::a9fe:a9fe', false], ['64:ff9b::10.0.0.1', false], ['2002:a00:1::1', false], ['::127.0.0.1', false],
        ['fec0::1', false], ['::ffff:7f00:1', false], ['0::ffff:10.0.0.1', false], ['0:0:0:0:0:0:0:1', false],
        ['2001:db8::1', false], ['2001:0:4136:e378:8000:63bf:3fff:fdd2', false], ['198.18.0.1', false], ['192.0.0.8', false],
        ['93.184.216.34', true], ['2606:2800:220:1:248:1893:25c8:1946', true],
    ])('%s -> %s', (ip, expected) => expect(isPublicAddress(ip)).toBe(expected));
});

describe('createProbe', () => {
    test.each(['10.0.0.5', '127.0.0.1', '169.254.169.254', '::1'])('refuses a host resolving to %s and never sends a request', async ip => {
        const request = jest.fn();
        const probe = createProbe({ lookup: lookupOf(ip), request });
        expect(await probe('docs.acme.com', provider)).toBeNull();
        expect(request).not.toHaveBeenCalled();
    });

    test('refuses when any one of several addresses is private', async () => {
        const request = jest.fn();
        const probe = createProbe({ lookup: lookupOf('93.184.216.34', '10.0.0.5'), request });
        expect(await probe('docs.acme.com', provider)).toBeNull();
        expect(request).not.toHaveBeenCalled();
    });

    test('requests the validated address, not the name, with the Host and User-Agent', async () => {
        const request = jest.fn(async () => ({ status: 404, body: 'Repository not found' }));
        const probe = createProbe({ lookup: lookupOf('93.184.216.34'), request });
        expect(await probe('docs.acme.com', provider)).toEqual({ matched: true, status: 404 });
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][0]).toMatchObject({
            scheme: 'https', host: 'docs.acme.com', address: '93.184.216.34', family: 4, path: '/', timeoutMs: 8000, maxBytes: 100 * 1024,
            headers: { 'User-Agent': 'Atalaia-ReconChecks/1 (owned-domain check)' },
        });
    });

    test('does not follow a 301: each scheme is asked once, the redirect status is the answer', async () => {
        const request = jest.fn(async () => ({ status: 301, body: '' }));
        const probe = createProbe({ lookup: lookupOf('93.184.216.34'), request });
        expect(await probe('docs.acme.com', provider)).toEqual({ matched: false, status: 301 });
        expect(request).toHaveBeenCalledTimes(2);
    });

    test('a signature past the 100 KB cap is not seen', async () => {
        const body = `${'x'.repeat(100 * 1024)}Repository not found`;
        const probe = createProbe({ lookup: lookupOf('93.184.216.34'), request: async () => ({ status: 200, body }) });
        expect((await probe('docs.acme.com', provider)).matched).toBe(false);
    });

    test('falls back to http when https errors, and gives up with null when both do', async () => {
        const request = jest.fn(async ({ scheme }) => {
            if (scheme === 'https') throw new Error('TLS');
            return { status: 404, body: 'Repository not found' };
        });
        expect(await createProbe({ lookup: lookupOf('93.184.216.34'), request })('docs.acme.com', provider)).toEqual({ matched: true, status: 404 });
        expect(request.mock.calls.map(c => c[0].scheme)).toEqual(['https', 'http']);

        const dead = createProbe({ lookup: lookupOf('93.184.216.34'), request: async () => { throw new Error('refused'); } });
        expect(await dead('docs.acme.com', provider)).toBeNull();
    });

    test('https answering without the signature still lets http be tried, and a match on either wins', async () => {
        const request = jest.fn(async ({ scheme }) =>
            scheme === 'https' ? { status: 200, body: 'generic page' } : { status: 404, body: 'Repository not found' }
        );
        const probe = createProbe({ lookup: lookupOf('93.184.216.34'), request });
        expect(await probe('docs.acme.com', provider)).toEqual({ matched: true, status: 404 });
        expect(request.mock.calls.map(c => c[0].scheme)).toEqual(['https', 'http']);
    });

    test('a host that does not resolve is null', async () => {
        const probe = createProbe({ lookup: async () => { throw new Error('ENOTFOUND'); }, request: jest.fn() });
        expect(await probe('docs.acme.com', provider)).toBeNull();
    });
});

describe('defaultRequest (against a local server)', () => {
    let server;
    let port;
    const seen = [];

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            seen.push({ url: req.url, headers: req.headers });
            if (req.url === '/redirect') { res.writeHead(301, { Location: '/elsewhere' }); return res.end(); }
            if (req.url === '/big') { res.writeHead(200); return res.end('y'.repeat(300 * 1024)); }
            if (req.url === '/slow') return; // never answers
            if (req.url === '/drip') {
                res.writeHead(200);
                const t = setInterval(() => res.write('x'), 40);
                res.on('close', () => clearInterval(t));
                return;
            }
            res.writeHead(404); res.end('Repository not found');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        ({ port } = server.address());
    });
    afterAll(() => new Promise(resolve => server.close(resolve)));

    const call = (over = {}) =>
        defaultRequest({
            scheme: 'http', host: 'docs.acme.com', address: '127.0.0.1', family: 4, port, path: '/',
            headers: { 'User-Agent': 'Atalaia-ReconChecks/1 (owned-domain check)' }, timeoutMs: 1000, maxBytes: 100 * 1024, ...over,
        });

    test('connects to the pinned address and sends the name as Host', async () => {
        const res = await call();
        expect(res).toEqual({ status: 404, body: 'Repository not found' });
        expect(seen.at(-1).headers.host).toBe(`docs.acme.com:${port}`);
        expect(seen.at(-1).headers['user-agent']).toBe('Atalaia-ReconChecks/1 (owned-domain check)');
    });

    test('does not follow a redirect', async () => {
        const before = seen.length;
        const res = await call({ path: '/redirect' });
        expect(res.status).toBe(301);
        expect(seen.length - before).toBe(1);
    });

    test('stops reading at the byte cap', async () => {
        const res = await call({ path: '/big' });
        expect(res.status).toBe(200);
        expect(res.body.length).toBe(100 * 1024);
    });

    test('a server that drips bytes forever is cut off by the total deadline, not just the idle one', async () => {
        const started = Date.now();
        await expect(call({ path: '/drip', timeoutMs: 300 })).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(1500);
    });

    test('times out on a server that never answers', async () => {
        await expect(call({ path: '/slow', timeoutMs: 100 })).rejects.toThrow();
    });
});
