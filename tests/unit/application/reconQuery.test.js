import { describe, test, expect } from '@jest/globals';

const { scopeDork } = await import('#app/application/reconQuery.js');

describe('scopeDork', () => {
    test('prepends site:<domain> to a standalone dork', () => {
        const r = scopeDork('filetype:env DB_PASSWORD', 'ex.com');
        expect(r.skipped).toBe(false);
        expect(r.query).toBe('site:ex.com filetype:env DB_PASSWORD');
    });

    test('skips a dork that already pins a different site:', () => {
        const r = scopeDork('site:other.com inurl:admin', 'ex.com');
        expect(r.skipped).toBe(true);
        expect(r.query).toBeNull();
        expect(r.reason).toMatch(/foreign site/i);
    });

    test('keeps a dork that already pins the same domain without doubling it', () => {
        const r = scopeDork('site:ex.com inurl:admin', 'ex.com');
        expect(r.skipped).toBe(false);
        expect(r.query).toBe('site:ex.com inurl:admin');
    });

    test('rejects an empty domain', () => {
        expect(scopeDork('filetype:env', '').skipped).toBe(true);
    });
});
