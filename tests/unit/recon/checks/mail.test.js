import { evaluate, parseSpf, parseDmarc, countSpfLookups, DKIM_SELECTORS } from '#app/infrastructure/recon/checks/mail.js';
import { createResolver } from '#app/infrastructure/recon/checks/dnsResolver.js';
import { CHECK_CATALOG } from '#app/infrastructure/recon/checks/checkCatalog.js';

const MAIL_IDS = Object.keys(CHECK_CATALOG).filter(id => id.startsWith('mail.'));
const ok = records => ({ status: 'ok', records });
const err = code => ({ status: 'error', code });
const MX = [{ exchange: 'aspmx.l.google.com', priority: 1 }];

/** A resolver stub keyed "type:host"; anything not listed is "no data". */
const fake = data => {
    const get = (type, host) => data[`${type}:${host}`] ?? { status: 'nodata' };
    return {
        txt: async h => get('txt', h),
        mx: async h => get('mx', h),
        cname: async h => get('cname', h),
        a: async h => get('a', h),
    };
};

const HEALTHY = {
    'txt:acme.com': ok(['v=spf1 include:_spf.google.com -all']),
    'txt:_spf.google.com': ok(['v=spf1 ip4:1.2.3.4 -all']),
    'txt:_dmarc.acme.com': ok(['v=DMARC1; p=reject; rua=mailto:dmarc@acme.com']),
    'mx:acme.com': ok(MX),
    'txt:google._domainkey.acme.com': ok(['v=DKIM1; k=rsa; p=MIGfMA0']),
};
const run = async (over = {}, asset = 'acme.com') => evaluate({ value: asset }, { resolver: fake({ ...HEALTHY, ...over }) });
const by = results => Object.fromEntries(results.map(r => [r.checkId, r]));
const failing = results => results.filter(r => r.state === 'fail').map(r => r.checkId);

describe('mail checks: contract', () => {
    test('a healthy domain passes every check, one result per check id, subject is the asset', async () => {
        const results = await run();
        expect(results.map(r => r.checkId).sort()).toEqual([...MAIL_IDS].sort());
        expect(results.every(r => r.state === 'pass' && r.subject === 'acme.com')).toBe(true);
    });

    test('a failed core lookup makes every check unknown', async () => {
        for (const key of ['txt:acme.com', 'txt:_dmarc.acme.com', 'mx:acme.com']) {
            const results = await run({ [key]: err('ESERVFAIL') });
            expect(results).toHaveLength(MAIL_IDS.length);
            expect(results.every(r => r.state === 'unknown')).toBe(true);
        }
    });

    test('a domain that does not exist is unknown, never a pass', async () => {
        const results = await run({ 'txt:acme.com': { status: 'nxdomain' } });
        expect(results.every(r => r.state === 'unknown')).toBe(true);
    });
});

describe('mail checks: SPF', () => {
    test('no SPF record: spf_missing MEDIUM and the other spf checks pass', async () => {
        const r = by(await run({ 'txt:acme.com': ok(['google-site-verification=abc']) }));
        expect(r['mail.spf_missing']).toMatchObject({ state: 'fail', verdict: 'confirmed', severity: 'MEDIUM' });
        for (const id of ['mail.spf_multiple', 'mail.spf_permissive', 'mail.spf_neutral', 'mail.spf_lookup_limit']) {
            expect(r[id].state).toBe('pass');
        }
    });

    test('two SPF records: spf_multiple', async () => {
        const r = by(await run({ 'txt:acme.com': ok(['v=spf1 -all', 'v=spf1 include:_spf.google.com -all']) }));
        expect(r['mail.spf_multiple'].state).toBe('fail');
        expect(r['mail.spf_missing'].state).toBe('pass');
    });

    test('+all and a bare all are spf_permissive HIGH', async () => {
        for (const spf of ['v=spf1 +all', 'v=spf1 ip4:1.2.3.4 all']) {
            const r = by(await run({ 'txt:acme.com': ok([spf]) }));
            expect(r['mail.spf_permissive']).toMatchObject({ state: 'fail', severity: 'HIGH' });
        }
    });

    test('?all and no all at all are spf_neutral; ~all is not a finding', async () => {
        for (const spf of ['v=spf1 ip4:1.2.3.4 ?all', 'v=spf1 ip4:1.2.3.4']) {
            expect(failing(await run({ 'txt:acme.com': ok([spf]) }))).toEqual(['mail.spf_neutral']);
        }
        expect(failing(await run({ 'txt:acme.com': ok(['v=spf1 ip4:1.2.3.4 ~all']) }))).toEqual([]);
        expect(failing(await run({ 'txt:acme.com': ok(['v=spf1 redirect=_spf.google.com']) }))).toEqual([]);
    });

    test('a replaced record passes the old check: +all gone, spf_missing takes over', async () => {
        const before = by(await run({ 'txt:acme.com': ok(['v=spf1 +all']) }));
        expect(before['mail.spf_permissive'].state).toBe('fail');
        const after = by(await run({ 'txt:acme.com': ok(['unrelated=1']) }));
        expect(after['mail.spf_permissive'].state).toBe('pass');
        expect(after['mail.spf_missing'].state).toBe('fail');
    });

    test('eleven lookup terms fail confirmed, ten pass', async () => {
        const includes = n => Array.from({ length: n }, (_, i) => `include:i${i}.acme.com`).join(' ');
        const leaves = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`txt:i${i}.acme.com`, ok(['v=spf1 -all'])]));
        const eleven = by(await run({ ...leaves, 'txt:acme.com': ok([`v=spf1 ${includes(11)} -all`]) }));
        expect(eleven['mail.spf_lookup_limit']).toMatchObject({ state: 'fail', verdict: 'confirmed', severity: 'MEDIUM' });
        const ten = by(await run({ ...leaves, 'txt:acme.com': ok([`v=spf1 ${includes(10)} -all`]) }));
        expect(ten['mail.spf_lookup_limit'].state).toBe('pass');
    });

    test('an include loop and a budget overrun end as an unverified spf_lookup_limit', async () => {
        const loop = by(await run({
            'txt:acme.com': ok(['v=spf1 include:a.acme.com -all']),
            'txt:a.acme.com': ok(['v=spf1 include:b.acme.com -all']),
            'txt:b.acme.com': ok(['v=spf1 include:a.acme.com -all']),
        }));
        expect(loop['mail.spf_lookup_limit']).toMatchObject({ state: 'fail', verdict: 'unverified' });
        expect(loop['mail.spf_lookup_limit'].reason).toMatch(/could not be completed/i);

        const many = by(await run({ 'txt:acme.com': ok([`v=spf1 ${'a '.repeat(40)}-all`]) }));
        expect(many['mail.spf_lookup_limit']).toMatchObject({ state: 'fail', verdict: 'unverified' });
    });

    test('a lookup error while counting makes spf_lookup_limit unknown, not a pass', async () => {
        const r = by(await run({
            'txt:acme.com': ok(['v=spf1 include:flaky.example -all']),
            'txt:flaky.example': err('ETIMEOUT'),
        }));
        expect(r['mail.spf_lookup_limit'].state).toBe('unknown');
    });

    test('TXT chunks of a long SPF record are joined before parsing', async () => {
        const backend = {
            resolveTxt: async host => {
                if (host === 'acme.com') return [['v=spf1 include:_spf.google.com ', 'ip4:1.2.3.4 -all']];
                if (host === '_spf.google.com') return [['v=spf1 -all']];
                if (host === '_dmarc.acme.com') return [['v=DMARC1; p=reject']];
                if (host === 'google._domainkey.acme.com') return [['v=DKIM1; p=KEY']];
                throw Object.assign(new Error('x'), { code: 'ENODATA' });
            },
            resolveMx: async () => MX,
            resolveCname: async () => { throw Object.assign(new Error('x'), { code: 'ENODATA' }); },
            resolve4: async () => [],
        };
        const results = await evaluate({ value: 'acme.com' }, { resolver: createResolver({ backend }) });
        expect(failing(results)).toEqual([]);
    });
});

describe('mail checks: DMARC', () => {
    test('no record: dmarc_missing MEDIUM', async () => {
        const r = by(await run({ 'txt:_dmarc.acme.com': { status: 'nodata' } }));
        expect(r['mail.dmarc_missing']).toMatchObject({ state: 'fail', verdict: 'confirmed', severity: 'MEDIUM' });
    });

    test('two records, no p=, a bad p=, and v=DMARC1 not first are dmarc_invalid', async () => {
        const cases = [
            ['v=DMARC1; p=reject', 'v=DMARC1; p=none'],
            ['v=DMARC1; rua=mailto:a@acme.com'],
            ['v=DMARC1; p=bogus'],
            ['p=reject; v=DMARC1'],
        ];
        for (const records of cases) {
            const r = by(await run({ 'txt:_dmarc.acme.com': ok(records) }));
            expect(r['mail.dmarc_invalid'].state).toBe('fail');
            expect(r['mail.dmarc_missing'].state).toBe('pass');
        }
    });

    test('p=none is dmarc_monitor_only LOW', async () => {
        const r = by(await run({ 'txt:_dmarc.acme.com': ok(['v=DMARC1; p=none']) }));
        expect(r['mail.dmarc_monitor_only']).toMatchObject({ state: 'fail', severity: 'LOW' });
    });

    test('an enforcing p with sp=none is dmarc_subdomain_open LOW', async () => {
        const r = by(await run({ 'txt:_dmarc.acme.com': ok(['v=DMARC1; p=quarantine; sp=none']) }));
        expect(r['mail.dmarc_subdomain_open']).toMatchObject({ state: 'fail', severity: 'LOW' });
        expect(r['mail.dmarc_monitor_only'].state).toBe('pass');
    });

    test('tags are case- and whitespace-insensitive: P=REJECT ; PCT=100 passes everything', async () => {
        expect(failing(await run({ 'txt:_dmarc.acme.com': ok(['v=DMARC1 ; P=REJECT ; PCT=100 ; SP=Reject']) }))).toEqual([]);
        expect(parseDmarc(['V=dmarc1; P=Reject'])).toMatchObject({ kind: 'ok', policy: 'reject' });
    });

    test('a subdomain asset inherits the parent DMARC', async () => {
        const r = by(await run({ 'txt:app.acme.com': ok(['v=spf1 -all']), 'mx:app.acme.com': ok(MX) }, 'app.acme.com'));
        expect(r['mail.dmarc_missing']).toMatchObject({ state: 'pass', evidence: { inheritedFrom: 'acme.com' } });
    });

    test('a miss on a multi-part suffix is confirmed: the walk checks the registrable domain and stops before the suffix', async () => {
        const co = by(await run({ 'txt:app.acme.co.uk': ok(['v=spf1 -all']), 'mx:app.acme.co.uk': ok(MX) }, 'app.acme.co.uk'));
        expect(co['mail.dmarc_missing']).toMatchObject({ state: 'fail', verdict: 'confirmed' });
        const br = by(await run({ 'txt:empresa.com.br': ok(['v=spf1 -all']), 'mx:empresa.com.br': ok(MX), 'txt:_dmarc.empresa.com.br': { status: 'nodata' } }, 'empresa.com.br'));
        expect(br['mail.dmarc_missing']).toMatchObject({ state: 'fail', verdict: 'confirmed' });
        const apex = by(await run({ 'txt:_dmarc.acme.com': { status: 'nodata' } }));
        expect(apex['mail.dmarc_missing']).toMatchObject({ state: 'fail', verdict: 'confirmed' });
    });

    test('a record published at a public suffix is never inherited', async () => {
        const r = by(await run({
            'txt:empresa.com.br': ok(['v=spf1 -all']), 'mx:empresa.com.br': ok(MX),
            'txt:_dmarc.empresa.com.br': { status: 'nodata' }, 'txt:_dmarc.com.br': ok(['v=DMARC1; p=reject']),
        }, 'empresa.com.br'));
        expect(r['mail.dmarc_missing'].state).toBe('fail');
    });

    test('an inherited record is judged on sp, the policy that applies to the subdomain', async () => {
        const base = { 'txt:app.acme.com': ok(['v=spf1 -all']), 'mx:app.acme.com': ok(MX) };
        const sp = by(await run({ ...base, 'txt:_dmarc.acme.com': ok(['v=DMARC1; p=none; sp=reject']) }, 'app.acme.com'));
        expect(sp['mail.dmarc_monitor_only'].state).toBe('pass');
        const open = by(await run({ ...base, 'txt:_dmarc.acme.com': ok(['v=DMARC1; p=reject; sp=none']) }, 'app.acme.com'));
        expect(open['mail.dmarc_monitor_only']).toMatchObject({ state: 'fail', severity: 'LOW' });
        expect(open['mail.dmarc_subdomain_open'].state).toBe('pass');
        const own = by(await run({ 'txt:_dmarc.acme.com': ok(['v=DMARC1; p=none; sp=reject']) }));
        expect(own['mail.dmarc_monitor_only'].state).toBe('fail');
    });
});

describe('mail checks: domains that send no mail', () => {
    test.each([
        ['no MX', { status: 'nodata' }],
        ['a null MX', ok([{ exchange: '', priority: 0 }])],
    ])('%s: missing SPF/DMARC and a neutral SPF drop to LOW', async (_name, mx) => {
        const r = by(await run({ 'mx:acme.com': mx, 'txt:acme.com': ok(['v=spf1 ip4:1.2.3.4']), 'txt:_dmarc.acme.com': { status: 'nodata' } }));
        expect(r['mail.spf_neutral'].severity).toBe('LOW');
        expect(r['mail.dmarc_missing'].severity).toBe('LOW');
        const none = by(await run({ 'mx:acme.com': mx, 'txt:acme.com': ok(['x=1']) }));
        expect(none['mail.spf_missing'].severity).toBe('LOW');
    });

    test('v=spf1 -all and p=reject pass on a no-mail domain', async () => {
        const r = await run({ 'mx:acme.com': { status: 'nodata' }, 'txt:acme.com': ok(['v=spf1 -all']) });
        expect(failing(r)).toEqual([]);
    });
});

describe('mail checks: DKIM', () => {
    test('a domain with MX and no key at any common selector: unverified LOW', async () => {
        const r = by(await run({ 'txt:google._domainkey.acme.com': { status: 'nodata' } }));
        expect(r['mail.dkim_not_found']).toMatchObject({ state: 'fail', verdict: 'unverified', severity: 'LOW' });
        expect(r['mail.dkim_not_found'].reason).toMatch(/selectors are arbitrary/i);
    });

    test('a domain with no MX has nothing to sign: pass', async () => {
        const r = by(await run({ 'mx:acme.com': { status: 'nodata' }, 'txt:google._domainkey.acme.com': { status: 'nodata' } }));
        expect(r['mail.dkim_not_found'].state).toBe('pass');
    });

    test('a failed selector lookup with no key found is unknown', async () => {
        const r = by(await run({ 'txt:google._domainkey.acme.com': { status: 'nodata' }, 'txt:selector1._domainkey.acme.com': err('ETIMEOUT') }));
        expect(r['mail.dkim_not_found'].state).toBe('unknown');
    });

    test('there are about seventeen common selectors', () => {
        expect(DKIM_SELECTORS.length).toBeGreaterThanOrEqual(15);
        expect(DKIM_SELECTORS).toEqual(expect.arrayContaining(['default', 'google', 'selector1', 'selector2']));
    });
});

describe('parsers', () => {
    test('parseSpf classifies none, multiple and ok', () => {
        expect(parseSpf(['x=1']).kind).toBe('none');
        expect(parseSpf(['v=spf1 -all', 'v=spf1 +all']).kind).toBe('multiple');
        expect(parseSpf(['v=spf1 ip4:1.2.3.4 -all'])).toMatchObject({ kind: 'ok', all: '-all' });
        expect(parseSpf(['v=spf1 redirect=_spf.x.com'])).toMatchObject({ kind: 'ok', all: null, redirect: '_spf.x.com' });
    });

    test('countSpfLookups counts include, a, mx, ptr, exists and redirect, and reports why it stopped', async () => {
        const resolver = fake({
            'txt:acme.com': ok(['v=spf1 include:x.acme.com a mx:m.acme.com ptr exists:e.acme.com -all']),
            'txt:x.acme.com': ok(['v=spf1 redirect=y.acme.com']),
            'txt:y.acme.com': ok(['v=spf1 -all']),
        });
        expect(await countSpfLookups('acme.com', resolver)).toMatchObject({ count: 6, complete: true });
        const loop = fake({ 'txt:l.acme.com': ok(['v=spf1 include:l.acme.com -all']) });
        expect(await countSpfLookups('l.acme.com', loop)).toMatchObject({ complete: false, reason: 'loop' });
    });
});
