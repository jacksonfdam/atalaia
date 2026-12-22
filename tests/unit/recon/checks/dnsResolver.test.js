import { createResolver, resolverFromSettings } from '#app/infrastructure/recon/checks/dnsResolver.js';

const dnsError = code => Object.assign(new Error(`queryA ${code}`), { code });
const backendOf = over => ({
    resolveCname: async () => [],
    resolveTxt: async () => [],
    resolveMx: async () => [],
    resolve4: async () => [],
    ...over,
});

describe('createResolver', () => {
    test('maps ENOTFOUND to nxdomain', async () => {
        const r = createResolver({ backend: backendOf({ resolve4: async () => { throw dnsError('ENOTFOUND'); } }) });
        expect(await r.a('gone.acme.com')).toEqual({ status: 'nxdomain' });
    });

    test('maps ENODATA to nodata', async () => {
        const r = createResolver({ backend: backendOf({ resolveCname: async () => { throw dnsError('ENODATA'); } }) });
        expect(await r.cname('www.acme.com')).toEqual({ status: 'nodata' });
    });

    test.each(['ESERVFAIL', 'ETIMEOUT', 'ECONNREFUSED'])('maps %s to error with the code', async code => {
        const r = createResolver({ backend: backendOf({ resolveMx: async () => { throw dnsError(code); } }) });
        expect(await r.mx('acme.com')).toEqual({ status: 'error', code });
    });

    test('a thrown error without a code is an error, never nxdomain', async () => {
        const r = createResolver({ backend: backendOf({ resolveTxt: async () => { throw new Error('boom'); } }) });
        expect(await r.txt('acme.com')).toEqual({ status: 'error', code: 'EUNKNOWN' });
    });

    test('returns the records when the lookup works', async () => {
        const r = createResolver({
            backend: backendOf({ resolveCname: async () => ['acme.github.io'], resolve4: async () => ['1.2.3.4'] }),
        });
        expect(await r.cname('docs.acme.com')).toEqual({ status: 'ok', records: ['acme.github.io'] });
        expect(await r.a('docs.acme.com')).toEqual({ status: 'ok', records: ['1.2.3.4'] });
    });

    test('an empty answer is nodata, not ok', async () => {
        const r = createResolver({ backend: backendOf({ resolveMx: async () => [] }) });
        expect(await r.mx('acme.com')).toEqual({ status: 'nodata' });
    });

    test('joins TXT chunks into one string per record', async () => {
        const r = createResolver({
            backend: backendOf({ resolveTxt: async () => [['v=spf1 include:a.example ', 'include:b.example -all'], ['other']] }),
        });
        expect(await r.txt('acme.com')).toEqual({
            status: 'ok',
            records: ['v=spf1 include:a.example include:b.example -all', 'other'],
        });
    });

    test('a call exceeding timeoutMs is error code ETIMEOUT', async () => {
        const r = createResolver({ timeoutMs: 20, backend: backendOf({ resolve4: () => new Promise(() => {}) }) });
        expect(await r.a('slow.acme.com')).toEqual({ status: 'error', code: 'ETIMEOUT' });
    });
});

describe('resolverFromSettings', () => {
    test('passes the pinned resolvers, trimmed, and none when empty', async () => {
        const seen = [];
        const make = servers => { seen.push(servers); return createResolver({ backend: backendOf({}) }); };
        await resolverFromSettings({ getSetting: async () => ' 1.1.1.1 , 8.8.8.8,, ', create: make });
        await resolverFromSettings({ getSetting: async () => '', create: make });
        expect(seen).toEqual([['1.1.1.1', '8.8.8.8'], []]);
    });
});
