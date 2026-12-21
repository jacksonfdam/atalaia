import { jest } from '@jest/globals';
import { baseUrlsFor, parseDomain, collect, loadBootstrap, resetBootstrapCache, kinds } from '#app/infrastructure/recon/surface/rdap.js';

/**
 * RDAP registration facts. Fixtures follow real responses (rdap.verisign.com,
 * IANA bootstrap): status strings, nameservers[].ldhName, an entity with the
 * `registrar` role, and an `expiration` event.
 */

const bootstrap = {
    version: '1.0',
    services: [
        [['com', 'net'], ['http://rdap.verisign.com/com/v1/', 'https://rdap.verisign.com/com/v1/']],
        [['uk'], ['https://rdap.nominet.uk/uk/']],
    ],
};

const person = {
    objectClassName: 'entity',
    roles: ['registrant'],
    handle: 'REG-1',
    vcardArray: ['vcard', [['version', {}, 'text', '4.0'], ['fn', {}, 'text', 'Jane Q. Registrant'], ['email', {}, 'text', 'jane@private.example'], ['tel', {}, 'text', '+1 555 0100'], ['adr', {}, 'text', ['', '', '1 Secret St', 'Town', '', '12345', 'US']]]],
};
const registrar = {
    objectClassName: 'entity',
    roles: ['registrar'],
    handle: '376',
    vcardArray: ['vcard', [['version', {}, 'text', '4.0'], ['fn', {}, 'text', 'Acme Registrar, Inc.']]],
};
const full = (over = {}) => ({
    ldhName: 'ACME.COM',
    status: ['client transfer prohibited', 'client delete prohibited'],
    entities: [person, registrar],
    nameservers: [{ ldhName: 'NS2.ACME.NET' }, { ldhName: 'ns1.acme.net' }],
    events: [
        { eventAction: 'registration', eventDate: '1995-08-14T04:00:00Z' },
        { eventAction: 'expiration', eventDate: '2027-08-13T04:00:00Z' },
    ],
    ...over,
});
const asItems = result => result.items.map(i => `${i.kind}:${i.value}`).sort();

describe('baseUrlsFor', () => {
    test('matches the last label, prefers https and ends each base with a slash', () => {
        expect(baseUrlsFor('acme.com', bootstrap)).toEqual(['https://rdap.verisign.com/com/v1/', 'http://rdap.verisign.com/com/v1/']);
        expect(baseUrlsFor('acme.co.uk', bootstrap)).toEqual(['https://rdap.nominet.uk/uk/']);
        expect(baseUrlsFor('Acme.COM', bootstrap)).toHaveLength(2);
    });
    test('a TLD without a service, or a malformed bootstrap, has none / throws', () => {
        expect(baseUrlsFor('acme.zz', bootstrap)).toEqual([]);
        expect(() => baseUrlsFor('acme.com', { services: 'nope' })).toThrow(/malformed/i);
    });
});

describe('parseDomain', () => {
    test('maps a full response onto the four kinds', () => {
        const result = parseDomain('acme.com', full());
        expect(asItems(result)).toEqual([
            'expiry:2027-08-13',
            'nameserver:ns1.acme.net',
            'nameserver:ns2.acme.net',
            'registrar:Acme Registrar, Inc.',
            'status:client delete prohibited',
            'status:client transfer prohibited',
        ]);
        expect(result.unavailable).toEqual({});
        for (const item of result.items) expect(item.details).toEqual({});
    });

    test('no contact data of any entity reaches an item', () => {
        const json = JSON.stringify(parseDomain('acme.com', full()));
        for (const leaked of ['Jane', 'jane@private', '555 0100', 'Secret St', '12345', 'REG-1']) expect(json).not.toContain(leaked);
    });

    test('redacted or empty nameservers make only that kind unavailable', () => {
        for (const nameservers of [undefined, [], [{ ldhName: 'REDACTED' }], [{}]]) {
            const result = parseDomain('acme.com', full({ nameservers }));
            expect(result.items.some(i => i.kind === 'nameserver')).toBe(false);
            expect(result.unavailable.nameserver).toMatch(/nameserver/i);
            expect(result.items.some(i => i.kind === 'expiry')).toBe(true);
        }
    });

    test('a missing expiration, an invalid date, a missing registrar and empty status are each unavailable', () => {
        expect(parseDomain('acme.com', full({ events: [] })).unavailable.expiry).toBeDefined();
        expect(parseDomain('acme.com', full({ events: [{ eventAction: 'expiration', eventDate: 'tomorrow' }] })).unavailable.expiry).toBeDefined();
        expect(parseDomain('acme.com', full({ entities: [person] })).unavailable.registrar).toBeDefined();
        expect(parseDomain('acme.com', full({ status: [] })).unavailable.status).toBeDefined();
    });

    test('a registrar entity with no vcard name falls back to its handle', () => {
        const result = parseDomain('acme.com', full({ entities: [{ roles: ['registrar'], handle: 'R-77' }] }));
        expect(asItems(result)).toContain('registrar:R-77');
    });

    test('not an object at all makes everything unavailable', () => {
        const result = parseDomain('acme.com', null);
        expect(result.items).toEqual([]);
        expect(Object.keys(result.unavailable).sort()).toEqual([...kinds].sort());
    });
});

describe('collect', () => {
    const asset = { value: 'acme.com' };
    const getBootstrap = async () => bootstrap;

    test('asks the registry for the domain with the RDAP accept header and returns items', async () => {
        const fetchJson = jest.fn(async () => full());
        const result = await collect(asset, { fetchJson, getBootstrap });
        expect(fetchJson.mock.calls[0][1]).toBe('https://rdap.verisign.com/com/v1/domain/acme.com');
        expect(fetchJson.mock.calls[0][2].headers.Accept).toBe('application/rdap+json');
        expect(asItems(result)).toContain('expiry:2027-08-13');
    });

    test('a TLD with no RDAP server is unavailable for every kind and nothing is requested', async () => {
        const fetchJson = jest.fn();
        const result = await collect({ value: 'acme.zz' }, { fetchJson, getBootstrap });
        expect(fetchJson).not.toHaveBeenCalled();
        expect(result.items).toEqual([]);
        expect(Object.keys(result.unavailable).sort()).toEqual([...kinds].sort());
        expect(result.unavailable.expiry).toMatch(/no RDAP server for \.zz/);
    });

    test('a 404 is unavailable with a hint to watch the registered domain, not an error', async () => {
        const fetchJson = jest.fn(async () => { throw new Error('rdap responded 404'); });
        const result = await collect({ value: 'www.acme.com' }, { fetchJson, getBootstrap });
        expect(result.items).toEqual([]);
        expect(result.unavailable.registrar).toMatch(/registered domain/);
    });

    test('a 500, a timeout or an unreachable bootstrap fail the source', async () => {
        await expect(collect(asset, { fetchJson: async () => { throw new Error('rdap responded 500'); }, getBootstrap })).rejects.toThrow(/500/);
        await expect(collect(asset, { fetchJson: jest.fn(), getBootstrap: async () => { throw new Error('bootstrap down'); } })).rejects.toThrow(/bootstrap down/);
    });

    test('falls back to the next base URL when the first one fails', async () => {
        const fetchJson = jest.fn()
            .mockRejectedValueOnce(new Error('rdap responded 503'))
            .mockResolvedValueOnce(full());
        const result = await collect(asset, { fetchJson, getBootstrap });
        expect(fetchJson.mock.calls[1][1]).toBe('http://rdap.verisign.com/com/v1/domain/acme.com');
        expect(result.items.length).toBeGreaterThan(0);
    });

    test('a value that is not a hostname is unavailable and requests nothing', async () => {
        const fetchJson = jest.fn();
        const result = await collect({ value: 'not a domain' }, { fetchJson, getBootstrap });
        expect(fetchJson).not.toHaveBeenCalled();
        expect(result.unavailable.registrar).toMatch(/domain name/i);
    });
});

describe('loadBootstrap', () => {
    beforeEach(() => resetBootstrapCache());

    test('is cached for 24 hours and refetched after', async () => {
        const fetchJson = jest.fn(async () => bootstrap);
        const t0 = new Date('2026-12-20T00:00:00Z');
        await loadBootstrap({ fetchJson, now: t0 });
        await loadBootstrap({ fetchJson, now: new Date(t0.getTime() + 23 * 3_600_000) });
        expect(fetchJson).toHaveBeenCalledTimes(1);
        await loadBootstrap({ fetchJson, now: new Date(t0.getTime() + 25 * 3_600_000) });
        expect(fetchJson).toHaveBeenCalledTimes(2);
    });

    test('a malformed bootstrap is an error and is not cached', async () => {
        const fetchJson = jest.fn(async () => ({ nope: true }));
        await expect(loadBootstrap({ fetchJson, now: new Date() })).rejects.toThrow(/malformed/i);
        await expect(loadBootstrap({ fetchJson, now: new Date() })).rejects.toThrow(/malformed/i);
        expect(fetchJson).toHaveBeenCalledTimes(2);
    });
});
