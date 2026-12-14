import { describe, test, expect } from '@jest/globals';

const { evaluateDorkResults } = await import('#app/application/evaluateDorkResults.js');

const asset = { id: 7, value: 'ex.com' };
const template = { id: 3, category: 'FILES_PASSWORDS' };

describe('evaluateDorkResults', () => {
    test('keeps on-domain and subdomain rows, drops off-domain rows', () => {
        const rows = [
            { url: 'https://ex.com/.env', title: 'root', snippet: 's1' },
            { url: 'https://sub.ex.com/.env', title: 'sub', snippet: 's2' },
            { url: 'https://evil.com/ex.com', title: 'evil', snippet: 's3' },
        ];
        const out = evaluateDorkResults({ asset, template, rows, provider: { name: 'serpapi', fidelity: 'high' } });
        expect(out.map(f => f.url)).toEqual(['https://ex.com/.env', 'https://sub.ex.com/.env']);
    });

    test('a high-fidelity provider yields a confirmed match', () => {
        const out = evaluateDorkResults({
            asset,
            template,
            rows: [{ url: 'https://ex.com/a', snippet: 'x' }],
            provider: { name: 'serpapi', fidelity: 'high' },
        });
        expect(out[0].verdict).toBe('match');
        expect(out[0].reason).toBeNull();
        expect(out[0].severity).toBe('CRITICAL');
    });

    test('a low-fidelity provider yields an unverified finding with a reason', () => {
        const out = evaluateDorkResults({
            asset,
            template,
            rows: [{ url: 'https://ex.com/a', snippet: 'x' }],
            provider: { name: 'googlecse', fidelity: 'low' },
        });
        expect(out[0].verdict).toBe('unverified');
        expect(out[0].reason).toMatch(/degraded/i);
    });

    test('carries the asset, template, provider and snippet through to the proto finding', () => {
        const out = evaluateDorkResults({
            asset,
            template,
            rows: [{ url: 'https://ex.com/a', title: 'A', snippet: 'secret' }],
            provider: { name: 'serpapi', fidelity: 'high' },
        });
        expect(out[0]).toMatchObject({
            assetId: 7,
            assetValue: 'ex.com',
            templateId: 3,
            category: 'FILES_PASSWORDS',
            provider: 'serpapi',
            url: 'https://ex.com/a',
            title: 'A',
            snippet: 'secret',
        });
    });

    test('a row with an unparseable URL is dropped, never thrown', () => {
        const out = evaluateDorkResults({
            asset,
            template,
            rows: [{ url: 'not a url', snippet: 'x' }, { url: 'https://ex.com/ok', snippet: 'y' }],
            provider: { name: 'serpapi', fidelity: 'high' },
        });
        expect(out.map(f => f.url)).toEqual(['https://ex.com/ok']);
    });
});
