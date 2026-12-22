import { CHECK_CATALOG, checkInfo } from '#app/infrastructure/recon/checks/checkCatalog.js';
import { result } from '#app/infrastructure/recon/checks/checkResult.js';
import { CHECK_FAMILIES, SEVERITY_RANK } from '#app/infrastructure/recon/checks/checkRegistry.js';

describe('check catalog', () => {
    test('has the thirteen checks of the spec', () => {
        expect(Object.keys(CHECK_CATALOG).sort()).toEqual([
            'mail.dkim_not_found', 'mail.dmarc_invalid', 'mail.dmarc_missing', 'mail.dmarc_monitor_only',
            'mail.dmarc_subdomain_open', 'mail.spf_lookup_limit', 'mail.spf_missing', 'mail.spf_multiple',
            'mail.spf_neutral', 'mail.spf_permissive',
            'takeover.dangling_cname', 'takeover.dangling_provider', 'takeover.provider_error_page',
        ]);
    });

    test('every entry has a title, a known severity, a family prefix and a remediation of at least 20 characters', () => {
        for (const [id, entry] of Object.entries(CHECK_CATALOG)) {
            expect(entry.title.length).toBeGreaterThan(0);
            expect(SEVERITY_RANK[entry.defaultSeverity]).toBeGreaterThan(0);
            expect(id.startsWith(`${entry.family}.`)).toBe(true);
            expect(entry.remediation.length).toBeGreaterThanOrEqual(20);
        }
    });

    test('default severities are the spec table', () => {
        const sev = id => CHECK_CATALOG[id].defaultSeverity;
        expect(sev('takeover.dangling_provider')).toBe('HIGH');
        expect(sev('takeover.dangling_cname')).toBe('MEDIUM');
        expect(sev('takeover.provider_error_page')).toBe('HIGH');
        expect(sev('mail.spf_permissive')).toBe('HIGH');
        expect(sev('mail.spf_missing')).toBe('MEDIUM');
        expect(sev('mail.dmarc_monitor_only')).toBe('LOW');
        expect(sev('mail.dkim_not_found')).toBe('LOW');
    });

    test('checkInfo returns the entry, or null for an unknown id', () => {
        expect(checkInfo('mail.spf_missing').family).toBe('mail');
        expect(checkInfo('mail.nope')).toBeNull();
    });
});

describe('result()', () => {
    test('throws on an unknown checkId and on a bad state', () => {
        expect(() => result({ checkId: 'mail.nope', subject: 'a.com', state: 'fail' })).toThrow(/unknown check/i);
        expect(() => result({ checkId: 'mail.spf_missing', subject: 'a.com', state: 'maybe' })).toThrow(/state/i);
    });

    test('defaults severity from the catalog and verdict to confirmed', () => {
        expect(result({ checkId: 'mail.spf_permissive', subject: 'a.com', state: 'fail' })).toEqual({
            checkId: 'mail.spf_permissive', subject: 'a.com', state: 'fail', verdict: 'confirmed',
            severity: 'HIGH', evidence: {}, reason: null,
        });
    });

    test('keeps an explicit severity, verdict, evidence and reason', () => {
        const r = result({
            checkId: 'takeover.dangling_cname', subject: 'x.a.com', state: 'fail', verdict: 'unverified',
            severity: 'LOW', evidence: { cname: 't.example' }, reason: 'why',
        });
        expect(r).toMatchObject({ verdict: 'unverified', severity: 'LOW', evidence: { cname: 't.example' }, reason: 'why' });
    });
});

describe('registry', () => {
    test('every checkId listed by a family exists in the catalog under that family', () => {
        for (const family of CHECK_FAMILIES) {
            for (const id of family.checks) expect(CHECK_CATALOG[id]?.family).toBe(family.family);
        }
    });

    test('severity ranks are ordered', () => {
        expect(SEVERITY_RANK).toEqual({ UNKNOWN: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 });
    });
});
