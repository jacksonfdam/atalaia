import { evaluate, matchProvider, NEEDS_PROBE } from '#app/infrastructure/recon/checks/takeover.js';
import { TAKEOVER_PROVIDERS } from '#app/infrastructure/recon/checks/takeoverProviders.js';
import { CHECK_CATALOG } from '#app/infrastructure/recon/checks/checkCatalog.js';

const IDS = Object.keys(CHECK_CATALOG).filter(id => id.startsWith('takeover.'));
const ok = records => ({ status: 'ok', records });
const NX = { status: 'nxdomain' };
const NODATA = { status: 'nodata' };
const ERR = { status: 'error', code: 'ESERVFAIL' };

/** Stub keyed "type:host"; a value may be a function (called per query) for sequences. */
const fake = data => {
    const get = async (type, host) => {
        const v = data[`${type}:${host}`] ?? NODATA;
        return typeof v === 'function' ? v() : v;
    };
    return { cname: h => get('cname', h), a: h => get('a', h), txt: h => get('txt', h), mx: h => get('mx', h) };
};
const run = (data, hosts, extra = {}) => evaluate({ value: 'acme.com' }, { resolver: fake(data), hosts, ...extra });
const by = results => Object.fromEntries(results.map(r => [r.checkId, r]));
const failing = results => results.filter(r => r.state === 'fail').map(r => r.checkId);

describe('takeover checks', () => {
    test('a host with no CNAME passes all three checks, one result each', async () => {
        const results = await run({ 'cname:www.acme.com': NODATA }, ['www.acme.com']);
        expect(results.map(r => r.checkId).sort()).toEqual([...IDS].sort());
        expect(results.every(r => r.state === 'pass' && r.subject === 'www.acme.com')).toBe(true);
    });

    test('provider target that does not exist: dangling_provider HIGH confirmed, the others pass', async () => {
        const r = by(await run({
            'cname:old.acme.com': ok(['acme-old.azurewebsites.net']),
            'cname:acme-old.azurewebsites.net': NODATA,
            'a:acme-old.azurewebsites.net': NX,
        }, ['old.acme.com']));
        expect(r['takeover.dangling_provider']).toMatchObject({ state: 'fail', verdict: 'confirmed', severity: 'HIGH' });
        expect(r['takeover.dangling_provider'].evidence).toMatchObject({ target: 'acme-old.azurewebsites.net', service: 'Microsoft Azure' });
        expect(r['takeover.dangling_cname'].state).toBe('pass');
        expect(r['takeover.provider_error_page'].state).toBe('pass');
    });

    test('non-provider target that does not exist: dangling_cname MEDIUM unverified with the spec reason', async () => {
        const r = by(await run({
            'cname:x.acme.com': ok(['gone.example.net']),
            'a:gone.example.net': NX,
        }, ['x.acme.com']));
        expect(r['takeover.dangling_cname']).toMatchObject({ state: 'fail', verdict: 'unverified', severity: 'MEDIUM' });
        expect(r['takeover.dangling_cname'].reason).toMatch(/target does not exist; a takeover needs the name to be claimable, which is not verified/);
        expect(r['takeover.dangling_provider'].state).toBe('pass');
    });

    test('a hop in the middle of the chain that does not exist is the dangling target', async () => {
        const r = by(await run({
            'cname:x.acme.com': ok(['hop.example.net']),
            'cname:hop.example.net': NX,
            'a:hop.example.net': NX,
        }, ['x.acme.com']));
        expect(r['takeover.dangling_cname'].evidence.target).toBe('hop.example.net');
    });

    test('a CNAME to a non-provider that resolves passes everything', async () => {
        const r = await run({ 'cname:x.acme.com': ok(['lb.example.net']), 'a:lb.example.net': ok(['1.2.3.4']) }, ['x.acme.com']);
        expect(failing(r)).toEqual([]);
        expect(r.every(x => x.state === 'pass')).toBe(true);
    });

    test('the host itself not existing is a pass: there is nothing to take over', async () => {
        const r = await run({ 'cname:gone.acme.com': NX }, ['gone.acme.com']);
        expect(r.every(x => x.state === 'pass')).toBe(true);
    });

    test('a healthy provider CNAME with no probe is unknown needs_probe and produces no fail', async () => {
        const r = await run({ 'cname:docs.acme.com': ok(['acme.bitbucket.io']), 'a:acme.bitbucket.io': ok(['1.2.3.4']) }, ['docs.acme.com']);
        expect(failing(r)).toEqual([]);
        expect(by(r)['takeover.provider_error_page']).toMatchObject({ state: 'unknown', reason: NEEDS_PROBE });
    });

    test('a probe that matches the provider signature makes provider_error_page fail confirmed HIGH', async () => {
        const probe = async (host, provider) => ({ matched: true, status: 404, provider: provider.service });
        const r = by(await run({ 'cname:docs.acme.com': ok(['acme.bitbucket.io']), 'a:acme.bitbucket.io': ok(['1.2.3.4']) }, ['docs.acme.com'], { probe }));
        expect(r['takeover.provider_error_page']).toMatchObject({ state: 'fail', verdict: 'confirmed', severity: 'HIGH' });
        expect(r['takeover.dangling_provider'].state).toBe('pass');
    });

    test.each([403, 429, 500, 503])('a probe answered %i without the signature is unknown, never a pass that clears a finding', async status => {
        const data = { 'cname:docs.acme.com': ok(['acme.bitbucket.io']), 'a:acme.bitbucket.io': ok(['1.2.3.4']) };
        const r = by(await run(data, ['docs.acme.com'], { probe: async () => ({ matched: false, status }) }));
        expect(r['takeover.provider_error_page'].state).toBe('unknown');
    });

    test('a probe that finds a normal page passes; one that could not run is unknown', async () => {
        const data = { 'cname:docs.acme.com': ok(['acme.bitbucket.io']), 'a:acme.bitbucket.io': ok(['1.2.3.4']) };
        const pass = by(await run(data, ['docs.acme.com'], { probe: async () => ({ matched: false, status: 200 }) }));
        expect(pass['takeover.provider_error_page'].state).toBe('pass');
        const unknown = by(await run(data, ['docs.acme.com'], { probe: async () => null }));
        expect(unknown['takeover.provider_error_page'].state).toBe('unknown');
    });

    test('a resolver error at any step makes all three checks unknown', async () => {
        for (const data of [
            { 'cname:x.acme.com': ERR },
            { 'cname:x.acme.com': ok(['t.example.net']), 'a:t.example.net': ERR },
        ]) {
            const r = await run(data, ['x.acme.com']);
            expect(r).toHaveLength(IDS.length);
            expect(r.every(x => x.state === 'unknown')).toBe(true);
        }
    });

    test('NXDOMAIN on the first query and a record on the second is unknown, not a finding', async () => {
        let calls = 0;
        const r = await run({
            'cname:x.acme.com': ok(['t.azurewebsites.net']),
            'a:t.azurewebsites.net': () => (++calls === 1 ? NX : ok(['1.2.3.4'])),
        }, ['x.acme.com']);
        expect(r.every(x => x.state === 'unknown')).toBe(true);
    });

    test('a CNAME loop and a nine-hop chain are unknown, not a hang', async () => {
        const loop = await run({ 'cname:a.acme.com': ok(['b.example.net']), 'cname:b.example.net': ok(['a.acme.com']) }, ['a.acme.com']);
        expect(loop.every(x => x.state === 'unknown')).toBe(true);
        const chain = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`cname:h${i}.example.net`, ok([`h${i + 1}.example.net`])]));
        const long = await run({ 'cname:x.acme.com': ok(['h0.example.net']), ...chain }, ['x.acme.com']);
        expect(long.every(x => x.state === 'unknown')).toBe(true);
    });

    test('at most ten hosts are in flight at once', async () => {
        let inFlight = 0;
        let peak = 0;
        const resolver = {
            cname: async () => {
                inFlight += 1;
                peak = Math.max(peak, inFlight);
                await new Promise(r => setTimeout(r, 5));
                inFlight -= 1;
                return NODATA;
            },
            a: async () => NODATA,
        };
        const hosts = Array.from({ length: 40 }, (_, i) => `h${i}.acme.com`);
        const results = await evaluate({ value: 'acme.com' }, { resolver, hosts });
        expect(results).toHaveLength(40 * IDS.length);
        expect(peak).toBeLessThanOrEqual(10);
    });
});

describe('provider matching', () => {
    test('matches on a label boundary, ignoring case and a trailing dot', () => {
        expect(matchProvider('acme.bitbucket.io').service).toBe('Bitbucket');
        expect(matchProvider('ACME.Bitbucket.IO.').service).toBe('Bitbucket');
        expect(matchProvider('bitbucket.io').service).toBe('Bitbucket');
    });

    test('evilbitbucket.io and bitbucket.io.attacker.net do not match', () => {
        expect(matchProvider('evilbitbucket.io')).toBeNull();
        expect(matchProvider('bitbucket.io.attacker.net')).toBeNull();
        expect(matchProvider('evils3.amazonaws.com')).toBeNull();
    });

    test('S3 matches the global and regional endpoints', () => {
        for (const name of ['acme.s3.amazonaws.com', 'acme.s3.eu-west-1.amazonaws.com', 'acme.s3-website-us-east-1.amazonaws.com']) {
            expect(matchProvider(name)?.service).toBe('Amazon S3');
        }
    });

    test('every provider is well formed: NXDOMAIN-proof or HTTP-proof with a signature', () => {
        for (const p of TAKEOVER_PROVIDERS) {
            expect(p.service).toBeTruthy();
            expect(p.suffix || p.pattern).toBeTruthy();
            expect(['nxdomain', 'http']).toContain(p.proof);
            if (p.proof === 'http') expect(p.signature.length).toBeGreaterThan(5);
        }
    });
});
