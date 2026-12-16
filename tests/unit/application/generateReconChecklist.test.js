import { describe, test, expect } from '@jest/globals';

const { generateReconChecklist } = await import('#app/application/generateReconChecklist.js');

const templates = [
    { id: 1, category: 'FILES_PASSWORDS', title: 'env', dork: 'filetype:env DB_PASSWORD', enabled: true },
    { id: 2, category: 'LOGIN_PORTALS', title: 'admin', dork: 'inurl:admin intitle:login', enabled: true },
    { id: 3, category: 'FILES_PASSWORDS', title: 'foreign', dork: 'site:other.com secret', enabled: true },
    { id: 4, category: 'OTHER', title: 'off', dork: 'anything', enabled: false },
];

describe('generateReconChecklist', () => {
    test('groups enabled templates by category and builds encoded search URLs', () => {
        const groups = generateReconChecklist('ex.com', templates);
        const byCat = Object.fromEntries(groups.map(g => [g.category, g]));
        expect(byCat.FILES_PASSWORDS).toBeDefined();
        expect(byCat.LOGIN_PORTALS).toBeDefined();
        const login = byCat.LOGIN_PORTALS.items[0];
        expect(login.query).toBe('site:ex.com inurl:admin intitle:login');
        expect(login.url).toBe(`https://www.google.com/search?q=${encodeURIComponent('site:ex.com inurl:admin intitle:login')}`);
    });

    test('marks a foreign-site template as skipped rather than dropping it', () => {
        const groups = generateReconChecklist('ex.com', templates);
        const pwd = groups.find(g => g.category === 'FILES_PASSWORDS');
        const foreign = pwd.items.find(i => i.title === 'foreign');
        expect(foreign.skipped).toBe(true);
        expect(foreign.url).toBeNull();
    });

    test('excludes disabled templates', () => {
        const groups = generateReconChecklist('ex.com', templates);
        expect(groups.find(g => g.category === 'OTHER')).toBeUndefined();
    });

    test('leaves term templates out: they are active-mode only', () => {
        const groups = generateReconChecklist('ex.com', [
            templates[1],
            { id: 9, category: 'LEAKED_DATA', title: 'paste', dork: 'site:pastebin.com {term}', target: 'term', enabled: true },
        ]);
        expect(groups.map(g => g.category)).toEqual(['LOGIN_PORTALS']);
    });
});
