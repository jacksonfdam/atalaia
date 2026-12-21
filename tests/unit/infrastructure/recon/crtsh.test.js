import { parseCertificates } from '#app/infrastructure/recon/surface/crtsh.js';

/** crt.sh parsing, pinned so sharing its name rules with Cert Spotter changes nothing. */

const now = new Date('2026-12-20T00:00:00Z');
const row = (over = {}) => ({
    id: 1,
    serial_number: '0ABC',
    name_value: 'vpn.acme.com\n*.dev.acme.com',
    common_name: 'vpn.acme.com',
    issuer_name: 'C=US, O=Let\'s Encrypt',
    not_before: '2026-11-01T00:00:00',
    not_after: '2027-02-01T00:00:00',
    ...over,
});

describe('parseCertificates', () => {
    test('scopes names to the domain, reduces wildcards and lower-cases', () => {
        const items = parseCertificates('acme.com', [row({ name_value: 'VPN.acme.com\n*.dev.acme.com\nacme.com\nevil.com\nbad_name.acme.com' })], { now });
        expect(items.filter(i => i.kind === 'subdomain').map(i => i.value)).toEqual(['dev.acme.com', 'vpn.acme.com']);
    });

    test('keeps only unexpired certificates, keyed by the lower-cased serial, once each', () => {
        const items = parseCertificates('acme.com', [row(), row({ id: 2 }), row({ id: 3, serial_number: 'FF', not_after: '2026-01-01T00:00:00' })], { now });
        const certs = items.filter(i => i.kind === 'certificate');
        expect(certs.map(c => c.value)).toEqual(['0abc']);
        expect(certs[0].details).toMatchObject({ commonName: 'vpn.acme.com', crtShId: 1 });
    });

    test('anything that is not an array of rows yields nothing', () => {
        expect(parseCertificates('acme.com', null, { now })).toEqual([]);
    });
});
