import { describe, test, expect } from '@jest/globals';

const { DorkCategory, isValidDorkCategory, normalizeDorkCategory } = await import(
    '#app/domain/enums/DorkCategory.js'
);

describe('DorkCategory', () => {
    test('exposes the GHDB category set as a frozen object', () => {
        expect(DorkCategory.FILES_PASSWORDS).toBe('FILES_PASSWORDS');
        expect(DorkCategory.LOGIN_PORTALS).toBe('LOGIN_PORTALS');
        expect(Object.isFrozen(DorkCategory)).toBe(true);
    });

    test('isValidDorkCategory recognizes a known value and rejects the rest', () => {
        expect(isValidDorkCategory('WEB_SERVER_DETECTION')).toBe(true);
        expect(isValidDorkCategory('NONSENSE')).toBe(false);
    });

    test('normalizeDorkCategory upper-cases a known value and returns null otherwise', () => {
        expect(normalizeDorkCategory('login_portals')).toBe(DorkCategory.LOGIN_PORTALS);
        expect(normalizeDorkCategory('  Files_Passwords ')).toBe(DorkCategory.FILES_PASSWORDS);
        expect(normalizeDorkCategory('nonsense')).toBeNull();
        expect(normalizeDorkCategory(null)).toBeNull();
    });
});
