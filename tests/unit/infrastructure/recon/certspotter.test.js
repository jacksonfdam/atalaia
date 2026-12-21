import { jest } from '@jest/globals';
import { SourceRateLimited } from '#app/infrastructure/recon/surface/sourceErrors.js';
import { parseIssuances, collect, kinds, MAX_PAGES } from '#app/infrastructure/recon/surface/certspotter.js';

/**
 * Cert Spotter's issuances, shaped like a real response (fields as served by
 * /v1/issuances with expand=dns_names&expand=serial_number).
 */

const now = new Date('2026-12-20T00:00:00Z');
const issuance = (over = {}) => ({
    id: '100',
    tbs_sha256: 'aa',
    cert_sha256: 'bb',
    dns_names: ['vpn.acme.com', '*.dev.acme.com'],
    pubkey_sha256: 'cc',
    not_before: '2026-11-01T00:00:00Z',
    not_after: '2027-02-01T00:00:00Z',
    revoked: false,
    serial_number: '7e7b58625b824ffc247c6d546a1da0aa',
    ...over,
});
const asset = { value: 'acme.com' };
const page = (body, status = 200, retryAfter = null) => ({ status, retryAfter, body });

describe('certspotter kinds', () => {
    test('reports subdomains only: its serial format was not checked against crt.sh, so it makes no certificate identity', () => {
        expect(kinds).toEqual(['subdomain']);
    });
});

describe('parseIssuances', () => {
    test('scopes names to the domain, reduces wildcards, drops non-hostnames and the apex, sorts', () => {
        const items = parseIssuances('acme.com', [
            issuance({ dns_names: ['VPN.acme.com', '*.dev.acme.com', 'acme.com', 'evil.com', 'bad_name.acme.com', 'x.acme.com.evil.com'] }),
        ], { now });
        expect(items).toEqual([
            { kind: 'subdomain', value: 'dev.acme.com', details: {} },
            { kind: 'subdomain', value: 'vpn.acme.com', details: {} },
        ]);
    });

    test('expired issuances add nothing, as crt.sh is asked to exclude them; a revoked one still names a real host', () => {
        const items = parseIssuances('acme.com', [
            issuance({ dns_names: ['old.acme.com'], not_after: '2026-01-01T00:00:00Z' }),
            issuance({ dns_names: ['revoked.acme.com'], revoked: true }),
        ], { now });
        expect(items.map(i => i.value)).toEqual(['revoked.acme.com']);
    });

    test('a missing dns_names list, a non-array and junk rows are tolerated', () => {
        expect(parseIssuances('acme.com', [issuance({ dns_names: undefined }), null, 'x'], { now })).toEqual([]);
        expect(parseIssuances('acme.com', null, { now })).toEqual([]);
    });

    test('caps the subdomains', () => {
        const names = Array.from({ length: 1200 }, (_, i) => `h${String(i).padStart(4, '0')}.acme.com`);
        expect(parseIssuances('acme.com', [issuance({ dns_names: names })], { now })).toHaveLength(1000);
    });
});

describe('collect', () => {
    const noKey = async () => ({ apiKey: null });

    test('pages with after=<last id> until an empty page, and returns what the pages named', async () => {
        const fetchPage = jest.fn()
            .mockResolvedValueOnce(page([issuance({ id: '1', dns_names: ['a.acme.com'] }), issuance({ id: '2', dns_names: ['b.acme.com'] })]))
            .mockResolvedValueOnce(page([issuance({ id: '3', dns_names: ['c.acme.com'] })]))
            .mockResolvedValueOnce(page([]));
        const items = await collect(asset, { fetchPage, resolveKey: noKey, now });
        expect(items.map(i => i.value)).toEqual(['a.acme.com', 'b.acme.com', 'c.acme.com']);
        expect(fetchPage.mock.calls[0][0]).toBe('https://api.certspotter.com/v1/issuances?domain=acme.com&include_subdomains=true&expand=dns_names');
        expect(fetchPage.mock.calls[1][0]).toContain('&after=2');
        expect(fetchPage.mock.calls[2][0]).toContain('&after=3');
    });

    test('sends the key only when one is configured', async () => {
        const fetchPage = jest.fn(async () => page([]));
        await collect(asset, { fetchPage, resolveKey: async () => ({ apiKey: 'k3y' }), now });
        expect(fetchPage.mock.calls[0][1]).toEqual({ apiKey: 'k3y' });
        await collect(asset, { fetchPage, resolveKey: noKey, now });
        expect(fetchPage.mock.calls[1][1]).toEqual({ apiKey: null });
    });

    test('a 429 is a SourceRateLimited carrying Retry-After seconds', async () => {
        const fetchPage = jest.fn(async () => page(null, 429, '120'));
        const err = await collect(asset, { fetchPage, resolveKey: noKey, now }).catch(e => e);
        expect(err).toBeInstanceOf(SourceRateLimited);
        expect(err.retryAfterSeconds).toBe(120);
    });

    test('any other non-2xx, even with Retry-After, fails the source; a 500 without it is a plain error', async () => {
        const limited = await collect(asset, { fetchPage: async () => page(null, 503, '30'), resolveKey: noKey, now }).catch(e => e);
        expect(limited).toBeInstanceOf(SourceRateLimited);
        const plain = await collect(asset, { fetchPage: async () => page(null, 500), resolveKey: noKey, now }).catch(e => e);
        expect(plain).toBeInstanceOf(Error);
        expect(plain).not.toBeInstanceOf(SourceRateLimited);
        expect(plain.message).toMatch(/500/);
    });

    test('a body that is not an array fails the source', async () => {
        await expect(collect(asset, { fetchPage: async () => page({ error: 'x' }), resolveKey: noKey, now })).rejects.toThrow(/unexpected/i);
    });

    test('a domain with more pages than the cap fails honestly instead of returning a partial list', async () => {
        let n = 0;
        const fetchPage = jest.fn(async () => page([issuance({ id: String(++n), dns_names: [`h${n}.acme.com`] })]));
        await expect(collect(asset, { fetchPage, resolveKey: noKey, now })).rejects.toThrow(/more than/i);
        expect(fetchPage).toHaveBeenCalledTimes(MAX_PAGES);
    });

    test('a failed later page fails the whole domain, items from earlier pages are not returned', async () => {
        const fetchPage = jest.fn()
            .mockResolvedValueOnce(page([issuance({ id: '1', dns_names: ['a.acme.com'] })]))
            .mockResolvedValueOnce(page(null, 500));
        await expect(collect(asset, { fetchPage, resolveKey: noKey, now })).rejects.toThrow(/500/);
    });
});
