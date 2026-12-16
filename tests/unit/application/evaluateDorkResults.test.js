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

describe('evaluateDorkResults — term templates', () => {
    const term = { id: 21, value: 'alice@acme.com' };
    const termTemplate = { id: 9, category: 'LEAKED_DATA', target: 'term' };
    const high = { name: 'serpapi', fidelity: 'high' };
    const low = { name: 'bing', fidelity: 'low' };

    test('a leak-site row showing the term in another case is a match keyed on the term asset', () => {
        const out = evaluateDorkResults({
            asset: term,
            template: termTemplate,
            rows: [{ url: 'https://pastebin.com/abc', title: 'dump', snippet: 'creds: Alice@Acme.com:hunter2' }],
            provider: high,
            pinnedHost: 'pastebin.com',
        });
        expect(out).toHaveLength(1);
        expect(out[0].verdict).toBe('match');
        expect(out[0].assetId).toBe(21);
        expect(out[0].severity).toBe('HIGH');
    });

    test('a term saved with quotes is checked as the phrase the query searched for', () => {
        const out = evaluateDorkResults({
            asset: { id: 22, value: '"acme internal"' },
            template: termTemplate,
            rows: [{ url: 'https://pastebin.com/abc', title: 'dump', snippet: 'acme internal wiki creds' }],
            provider: high,
            pinnedHost: 'pastebin.com',
        });
        expect(out[0].verdict).not.toBe('unverified');
    });

    test('a row without the term visible stays unverified', () => {
        const out = evaluateDorkResults({
            asset: term,
            template: termTemplate,
            rows: [{ url: 'https://pastebin.com/abc', title: 'dump', snippet: 'nothing here' }],
            provider: high,
            pinnedHost: 'pastebin.com',
        });
        expect(out[0].verdict).toBe('unverified');
        expect(out[0].reason).toBe('term not visible in result snippet');
    });

    test('a low-fidelity provider is unverified even with the term visible', () => {
        const out = evaluateDorkResults({
            asset: term,
            template: termTemplate,
            rows: [{ url: 'https://pastebin.com/abc', snippet: 'alice@acme.com' }],
            provider: low,
            pinnedHost: 'pastebin.com',
        });
        expect(out[0].verdict).toBe('unverified');
        expect(out[0].reason).toMatch(/degraded/);
    });

    test('rows off the pinned leak site are dropped', () => {
        const out = evaluateDorkResults({
            asset: term,
            template: termTemplate,
            rows: [
                { url: 'https://example.org/alice@acme.com', snippet: 'alice@acme.com' },
                { url: 'https://www.pastebin.com/x', snippet: 'alice@acme.com' },
            ],
            provider: high,
            pinnedHost: 'pastebin.com',
        });
        expect(out.map(f => f.url)).toEqual(['https://www.pastebin.com/x']);
    });

    test('own-domain term rows must be on the domain', () => {
        const out = evaluateDorkResults({
            asset: term,
            template: termTemplate,
            rows: [
                { url: 'https://sub.acme.com/team', snippet: 'alice@acme.com' },
                { url: 'https://evil.com/acme.com', snippet: 'alice@acme.com' },
            ],
            provider: high,
            domain: 'acme.com',
        });
        expect(out.map(f => f.url)).toEqual(['https://sub.acme.com/team']);
        expect(out[0].verdict).toBe('match');
    });
});
