import { parseCertificates, collect } from '#app/infrastructure/recon/surface/crtsh.js';
import { jest } from '@jest/globals';

const NOW = new Date('2026-12-19T00:00:00Z');
const row = over => ({
    id: 1, serial_number: '0A1B', issuer_name: 'C=US, O=Let\'s Encrypt, CN=R11', common_name: 'acme.com',
    name_value: 'acme.com\nwww.acme.com', not_before: '2026-11-01T00:00:00', not_after: '2027-02-01T00:00:00', ...over,
});

describe('crt.sh parsing', () => {
    test('lists the subdomains named on the certificates, wildcards reduced, apex and other domains left out', () => {
        const items = parseCertificates('acme.com', [
            row({ name_value: 'acme.com\n*.portal.acme.com\nVPN.acme.com\nevil-acme.com\nacme.com.attacker.net\nbad_name.acme.com' }),
        ], { now: NOW });
        expect(items.filter(i => i.kind === 'subdomain').map(i => i.value)).toEqual(['portal.acme.com', 'vpn.acme.com']);
    });

    test('keeps unexpired certificates once each, newest first, with their issuer and names', () => {
        const items = parseCertificates('acme.com', [
            row({ serial_number: '0A1B', not_before: '2026-10-01T00:00:00' }),
            row({ serial_number: '0a1b', id: 2 }),
            row({ serial_number: 'FFFF', not_before: '2026-12-01T00:00:00' }),
            row({ serial_number: 'DEAD', not_after: '2026-01-01T00:00:00' }),
        ], { now: NOW });
        const certs = items.filter(i => i.kind === 'certificate');
        expect(certs.map(c => c.value)).toEqual(['ffff', '0a1b']);
        expect(certs[0].details).toMatchObject({ issuer: expect.stringContaining('Let\'s Encrypt'), names: ['acme.com', 'www.acme.com'] });
    });

    test('a non-array answer yields nothing rather than throwing', () => {
        expect(parseCertificates('acme.com', null)).toEqual([]);
    });

    test('asks crt.sh for the domain and its subdomains, unexpired and deduplicated', async () => {
        const fetchJson = jest.fn(async () => []);
        await collect({ value: 'acme.com' }, { fetchJson });
        const url = fetchJson.mock.calls[0][1];
        expect(url).toBe('https://crt.sh/?q=%25.acme.com&output=json&exclude=expired&deduplicate=Y');
        expect(fetchJson.mock.calls[0][2]).toMatchObject({ timeoutMs: 60_000 });
    });
});
