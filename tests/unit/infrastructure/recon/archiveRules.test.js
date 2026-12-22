import { parseUrlTests, deriveRules, matchRule, loadRules } from '#app/infrastructure/recon/surface/archiveRules.js';
import { loadSeed } from '#app/infrastructure/recon/dorkCatalog.js';

/** URL rules derived from the dork catalog's URL-visible operators (ext, filetype, inurl). */

describe('parseUrlTests', () => {
    test('a filetype term is an extension test; bare words are dropped', () => {
        expect(parseUrlTests('filetype:env DB_PASSWORD')).toEqual([{ ext: ['env'] }]);
    });

    test('ext and inurl are ANDed, quotes stripped, values lower-cased', () => {
        expect(parseUrlTests('inurl:wp-config filetype:BAK')).toEqual([{ inurl: ['wp-config'] }, { ext: ['bak'] }]);
        expect(parseUrlTests('inurl:".git" intitle:"index of"')).toEqual([{ inurl: ['.git'] }]);
    });

    test('an OR group is any-of', () => {
        expect(parseUrlTests('(ext:bak OR ext:old OR ext:orig)')).toEqual([{ ext: ['bak', 'old', 'orig'] }]);
        expect(parseUrlTests('(inurl:error_log OR inurl:access_log OR inurl:debug.log)')).toEqual([{ inurl: ['error_log', 'access_log', 'debug.log'] }]);
    });

    test('intext, intitle, site and negations are dropped; so is a group any term of which cannot be tested', () => {
        expect(parseUrlTests('intext:"x" intitle:y')).toEqual([]);
        expect(parseUrlTests('-inurl:foobar ext:sql')).toEqual([{ ext: ['sql'] }]);
        expect(parseUrlTests('(ext:ini OR ext:conf) (intext:password OR intext:secret)')).toEqual([{ ext: ['ini', 'conf'] }]);
        expect(parseUrlTests('(ext:log OR intext:password)')).toEqual([]);
        expect(parseUrlTests('(ext:log OR inurl:debugging)')).toEqual([]);
    });

    test('an inurl value shorter than four characters is dropped', () => {
        expect(parseUrlTests('inurl:ab ext:sql')).toEqual([{ ext: ['sql'] }]);
    });
});

describe('matchRule', () => {
    const rule = tests => ({ ruleId: 'x', category: 'C', title: 't', severityHint: 'HIGH', tests });

    test('a dotfile has its name as extension', () => {
        expect(matchRule(rule([{ ext: ['env'] }]), '/.env')).toBe(true);
        expect(matchRule(rule([{ ext: ['env'] }]), '/app/.env')).toBe(true);
    });

    test('the extension is the last segment only, case-insensitively', () => {
        expect(matchRule(rule([{ ext: ['sql'] }]), '/backup/db.SQL')).toBe(true);
        expect(matchRule(rule([{ ext: ['sql'] }]), '/db.sql/readme')).toBe(false);
        expect(matchRule(rule([{ ext: ['env'] }]), '/x/ENV')).toBe(false);
    });

    test('every test must hold; inurl is a case-insensitive substring', () => {
        const r = rule([{ inurl: ['wp-config'] }, { ext: ['bak'] }]);
        expect(matchRule(r, '/a/WP-Config.bak')).toBe(true);
        expect(matchRule(r, '/a/wp-config.php')).toBe(false);
        expect(matchRule(r, '/a/other.bak')).toBe(false);
    });
});

describe('deriveRules over the catalog', () => {
    test('every rule has tests, and an intext-only template yields none', () => {
        const templates = loadSeed().filter(t => t.target === 'domain');
        const rules = deriveRules(templates);
        expect(rules.length).toBeGreaterThan(0);
        for (const rule of rules) expect(rule.tests.length).toBeGreaterThan(0);
        expect(rules.find(r => r.ruleId === 'sql-errors')).toBeUndefined();
        expect(rules.find(r => r.ruleId === 'stack-trace')).toBeUndefined();
    });

    test('the .env template yields an ext rule carrying its severity, and .git is reachable', () => {
        const rules = loadRules();
        const env = rules.find(r => r.ruleId === 'env-files');
        expect(env).toMatchObject({ severityHint: 'CRITICAL', category: 'FILES_PASSWORDS', tests: [{ ext: ['env'] }] });
        expect(matchRule(env, '/.env')).toBe(true);
        const git = rules.find(r => r.ruleId === 'git-config');
        expect(matchRule(git, '/.git/config')).toBe(true);
    });

    test('loadRules uses domain templates only', () => {
        const ids = new Set(loadRules().map(r => r.ruleId));
        for (const template of loadSeed().filter(t => t.target !== 'domain')) expect(ids.has(template.externalId)).toBe(false);
    });
});
