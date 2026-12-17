import { describe, test, expect } from '@jest/globals';

const { loadSeed } = await import('#app/infrastructure/recon/dorkCatalog.js');
const { isValidDorkCategory } = await import('#app/domain/enums/DorkCategory.js');
const { STACK_TAGS } = await import('#app/application/reconStackRelevance.js');
const { summarize } = await import('#app/infrastructure/notifiers/reconNotify.js');

const seed = loadSeed();

describe('bundled dork catalog', () => {
    test('every template carries a remediation', () => {
        const missing = seed.filter(t => !String(t.remediation ?? '').trim()).map(t => t.externalId);
        expect(missing).toEqual([]);
    });

    test('every template has a valid category and a unique (source, externalId)', () => {
        expect(seed.filter(t => !isValidDorkCategory(t.category)).map(t => t.externalId)).toEqual([]);
        const keys = seed.map(t => `${t.source}/${t.externalId}`);
        expect(new Set(keys).size).toBe(keys.length);
    });

    test('a technology tag is one the stack filter knows, so no dork is silently never filtered', () => {
        const technologyTags = new Set(['jenkins', 'wordpress', 'phpmyadmin', 'phpinfo', 'apache', 'laravel', 'swagger', 'camera', 'iot', 'docker', 'aws', 'azure']);
        for (const tag of technologyTags) expect(STACK_TAGS).toHaveProperty(tag);
    });
});

describe('recon alert', () => {
    test('carries the fix when the template has one', () => {
        const { text } = summarize({ severity: 'HIGH', assetValue: 'a.com', category: 'BACKUPS', url: 'https://a.com/x.bak', provider: 'serpapi', remediation: 'Delete the file.' });
        expect(text).toContain('Fix: Delete the file.');
    });

    test('omits the line when there is none', () => {
        const { text } = summarize({ severity: 'HIGH', assetValue: 'a.com', category: 'BACKUPS', url: 'https://a.com/x.bak', provider: 'serpapi' });
        expect(text).not.toContain('Fix:');
    });
});
