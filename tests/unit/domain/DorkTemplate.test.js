import { describe, test, expect } from '@jest/globals';

const DorkTemplate = (await import('#app/domain/entities/DorkTemplate.js')).default;
const { DorkCategory } = await import('#app/domain/enums/DorkCategory.js');

describe('DorkTemplate entity', () => {
    test('normalizes category and coerces enabled to a real boolean', () => {
        const t = new DorkTemplate({
            source: 'ghdb',
            externalId: '1234',
            category: 'files_passwords',
            title: 'Exposed .env',
            dork: 'filetype:env DB_PASSWORD',
            enabled: 1,
        });
        expect(t.category).toBe(DorkCategory.FILES_PASSWORDS);
        expect(t.enabled).toBe(true);
    });

    test('defaults enabled to true and tags to an array', () => {
        const t = new DorkTemplate({ source: 'ghdb', externalId: '1', category: 'OTHER', dork: 'x' });
        expect(t.enabled).toBe(true);
        expect(Array.isArray(t.tags)).toBe(true);
    });

    test('keeps the raw dork verbatim', () => {
        const t = new DorkTemplate({ source: 'ghdb', externalId: '1', category: 'OTHER', dork: 'intitle:"index of"' });
        expect(t.dork).toBe('intitle:"index of"');
    });
});
