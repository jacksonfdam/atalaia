import { jest } from '@jest/globals';
import { resolveHosts, isPublicIPv4, parseCpe, MAX_HOSTS } from '#app/infrastructure/recon/surface/hosts.js';
import * as internetDb from '#app/infrastructure/recon/surface/internetDb.js';
import * as shodan from '#app/infrastructure/recon/surface/shodan.js';

describe('resolving the hosts behind a domain', () => {
    test('maps each public address to the names that resolve to it, apex first', async () => {
        const answers = { 'acme.com': ['203.0.113.10'], 'www.acme.com': ['203.0.113.10'], 'vpn.acme.com': ['198.51.100.7'] };
        const resolve4 = jest.fn(async host => answers[host] ?? []);
        const known = [{ kind: 'subdomain', value: 'www.acme.com' }, { kind: 'subdomain', value: 'vpn.acme.com' }, { kind: 'certificate', value: 'ffff' }];
        const map = await resolveHosts({ value: 'acme.com' }, known, { resolve4 });
        expect([...map]).toEqual([['203.0.113.10', ['acme.com', 'www.acme.com']], ['198.51.100.7', ['vpn.acme.com']]]);
        expect(resolve4).toHaveBeenCalledTimes(3);
    });

    test('private and reserved addresses are never looked up anywhere', async () => {
        const resolve4 = async () => ['10.0.0.4', '192.168.1.1', '172.20.0.1', '127.0.0.1', '100.64.0.1', '203.0.113.10'];
        const map = await resolveHosts({ value: 'acme.com' }, [], { resolve4 });
        expect([...map.keys()]).toEqual(['203.0.113.10']);
        expect(isPublicIPv4('172.32.0.1')).toBe(true);
        expect(isPublicIPv4('not-an-ip')).toBe(false);
    });

    test('a name that does not resolve is skipped, not fatal', async () => {
        const resolve4 = async host => { if (host === 'gone.acme.com') throw new Error('ENOTFOUND'); return ['203.0.113.10']; };
        const map = await resolveHosts({ value: 'acme.com' }, [{ kind: 'subdomain', value: 'gone.acme.com' }], { resolve4 });
        expect([...map.keys()]).toEqual(['203.0.113.10']);
    });

    test('resolves at most MAX_HOSTS names', async () => {
        const resolve4 = jest.fn(async () => []);
        const known = Array.from({ length: 80 }, (_, i) => ({ kind: 'subdomain', value: `h${i}.acme.com` }));
        await resolveHosts({ value: 'acme.com' }, known, { resolve4 });
        expect(resolve4).toHaveBeenCalledTimes(MAX_HOSTS);
    });

    test('reads vendor, product and version from both CPE forms', () => {
        expect(parseCpe('cpe:/a:nginx:nginx:1.18.0')).toEqual({ vendor: 'nginx', product: 'nginx', version: '1.18.0' });
        expect(parseCpe('cpe:2.3:a:openbsd:openssh:8.2:*:*:*:*:*:*:*')).toEqual({ vendor: 'openbsd', product: 'openssh', version: '8.2' });
        expect(parseCpe('cpe:/o:canonical:ubuntu_linux')).toEqual({ vendor: 'canonical', product: 'ubuntu_linux', version: null });
    });
});

const resolve = async () => new Map([['203.0.113.10', ['acme.com']]]);

describe('InternetDB source', () => {
    test('turns ports and CPEs into port and service items', () => {
        const items = internetDb.itemsFor('203.0.113.10', ['acme.com'], { ports: [443, 22], cpes: ['cpe:/a:nginx:nginx:1.18.0'], tags: ['cdn'], vulns: ['CVE-2021-23017'] });
        expect(items.map(i => [i.kind, i.value])).toEqual([
            ['port', '203.0.113.10:443'], ['port', '203.0.113.10:22'], ['service', '203.0.113.10 cpe:/a:nginx:nginx:1.18.0'],
        ]);
        expect(items[0].details).toMatchObject({ port: 443, hosts: ['acme.com'], tags: ['cdn'], vulns: ['CVE-2021-23017'] });
        expect(items[2].details).toMatchObject({ product: 'nginx', version: '1.18.0' });
    });

    test('asks InternetDB about the address only; a 404 means nothing known', async () => {
        const fetchJson = jest.fn(async () => { throw new Error('InternetDB responded 404'); });
        await expect(internetDb.collect({ value: 'acme.com' }, { fetchJson, resolve })).resolves.toEqual([]);
        expect(fetchJson).toHaveBeenCalledWith('InternetDB', 'https://internetdb.shodan.io/203.0.113.10');
    });

    test('any other failure fails the source, so its kinds are not reconciled', async () => {
        const fetchJson = async () => { throw new Error('InternetDB responded 429'); };
        await expect(internetDb.collect({ value: 'acme.com' }, { fetchJson, resolve })).rejects.toThrow('429');
    });
});

describe('Shodan source', () => {
    const host = {
        data: [
            { port: 443, transport: 'tcp', product: 'nginx', version: '1.18.0', cpe23: ['cpe:2.3:a:f5:nginx:1.18.0'], _shodan: { module: 'https' } },
            { port: 8080, transport: 'tcp', product: 'Jetty' },
            { port: 'bad' },
        ],
    };

    test('turns each banner into a port and its service', () => {
        const items = shodan.itemsFor('203.0.113.10', ['acme.com'], host);
        expect(items.map(i => [i.kind, i.value])).toEqual([
            ['port', '203.0.113.10:443'], ['service', '203.0.113.10 cpe:2.3:a:f5:nginx:1.18.0'],
            ['port', '203.0.113.10:8080'], ['service', '203.0.113.10:8080 Jetty'],
        ]);
        expect(items[0].details).toMatchObject({ transport: 'tcp', module: 'https' });
    });

    test('refuses to run without a key', async () => {
        await expect(shodan.collect({ value: 'acme.com' }, { apiKey: '', resolve })).rejects.toThrow('No Shodan API key');
    });

    test('never lets the key into an error message', async () => {
        const fetchJson = async (_label, url) => { throw new Error(`Shodan responded 401 for ${url}`); };
        const err = await shodan.collect({ value: 'acme.com' }, { apiKey: 'sk-secret', fetchJson, resolve }).catch(e => e);
        expect(err.message).not.toContain('sk-secret');
    });
});
