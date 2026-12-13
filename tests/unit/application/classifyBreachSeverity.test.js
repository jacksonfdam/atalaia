import { describe, test, expect } from '@jest/globals';

const { classifyBreachSeverity } = await import('#app/application/classifyBreachSeverity.js');

describe('classifyBreachSeverity', () => {
    test('a plaintext credential is CRITICAL', () => {
        expect(classifyBreachSeverity({ secret: 'plaintext' })).toBe('CRITICAL');
    });

    test('a hashed credential is HIGH', () => {
        expect(classifyBreachSeverity({ secret: 'hash' })).toBe('HIGH');
    });

    test('a bare mention is MEDIUM, a keyword LOW', () => {
        expect(classifyBreachSeverity({ secret: null, assetKind: 'EMAIL' })).toBe('MEDIUM');
        expect(classifyBreachSeverity({ secret: null, assetKind: 'KEYWORD' })).toBe('LOW');
    });

    test('a premium source nudges a mention up one step', () => {
        expect(classifyBreachSeverity({ assetKind: 'KEYWORD', sourceTier: 'premium' })).toBe('MEDIUM');
        expect(classifyBreachSeverity({ assetKind: 'EMAIL', sourceTier: 'premium' })).toBe('HIGH');
    });

    test('a bulk dump nudges a mention up one step', () => {
        expect(classifyBreachSeverity({ assetKind: 'EMAIL', recordCount: 5000 })).toBe('HIGH');
    });

    test('a secret is never nudged below CRITICAL/HIGH', () => {
        expect(classifyBreachSeverity({ secret: 'plaintext', sourceTier: 'premium', recordCount: 1 })).toBe('CRITICAL');
    });
});
