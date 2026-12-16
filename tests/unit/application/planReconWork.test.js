import { describe, test, expect } from '@jest/globals';

const { planReconWork, cursorKey } = await import('#app/application/planReconWork.js');

const d1 = { id: 1, kind: 'DOMAIN', value: 'acme.com' };
const d2 = { id: 2, kind: 'DOMAIN', value: 'acme.io' };
const t1 = { id: 11, kind: 'EMAIL', value: 'a@acme.com' };
const t2 = { id: 12, kind: 'KEYWORD', value: 'acme-internal' };
const t3 = { id: 13, kind: 'USERNAME', value: 'jdoe' };

const domainTpl = { id: 100, target: 'domain', dork: 'filetype:env' };
const leakTpl = { id: 200, target: 'term', dork: 'site:pastebin.com {term}' };
const ownTpl = { id: 300, target: 'term', dork: 'site:{domain} {term}' };

const templates = [domainTpl, leakTpl, ownTpl];

describe('planReconWork', () => {
    test('builds domain, leak-site and own-domain units', () => {
        const units = planReconWork({
            templates,
            domains: [d1, d2],
            terms: [t1, t2, t3],
            cursor: new Map(),
            providers: 1,
            budget: 1000,
        });
        expect(units).toHaveLength(2 + 3 + 6);
        expect(units.filter(u => u.template === domainTpl).every(u => u.domain === null)).toBe(true);
        expect(units.filter(u => u.template === leakTpl).map(u => u.asset.id)).toEqual([11, 12, 13]);
        const own = units.filter(u => u.template === ownTpl);
        expect(own.every(u => u.domain && u.asset.kind !== 'DOMAIN')).toBe(true);
    });

    test('takes never-scanned units first, then the oldest, within the budget', () => {
        const cursor = new Map([
            [cursorKey(100, 1, null), '2026-12-01T00:00:00Z'],
            [cursorKey(100, 2, null), '2026-11-01T00:00:00Z'],
        ]);
        const units = planReconWork({
            templates: [domainTpl, leakTpl],
            domains: [d1, d2],
            terms: [t1],
            cursor,
            providers: 1,
            budget: 2,
        });
        expect(units.map(u => [u.template.id, u.asset.id])).toEqual([
            [200, 11],
            [100, 2],
        ]);
    });

    test('with terms but no domains only leak-site units exist', () => {
        const units = planReconWork({
            templates,
            domains: [],
            terms: [t1, t2],
            cursor: new Map(),
            providers: 1,
            budget: 1000,
        });
        expect(units.map(u => u.template.id)).toEqual([200, 200]);
    });

    test('each unit costs one query per provider, and at least one unit always runs', () => {
        const base = { templates: [domainTpl], domains: [d1, d2], terms: [], cursor: new Map() };
        expect(planReconWork({ ...base, providers: 2, budget: 3 })).toHaveLength(1);
        expect(planReconWork({ ...base, providers: 5, budget: 1 })).toHaveLength(1);
        expect(planReconWork({ ...base, providers: 1, budget: 4 })).toHaveLength(2);
    });

    test('cursorKey uses 0 for a unit with no domain', () => {
        expect(cursorKey(1, 2, null)).toBe('1:2:0');
        expect(cursorKey(1, 2, 3)).toBe('1:2:3');
    });
});
