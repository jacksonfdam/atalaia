/**
 * A ransomware listing is a confirmed public claim against the company, so it
 * outranks a mention: CRITICAL for the operator's own domain, HIGH for a third
 * party's domain or a keyword.
 */
import { test, expect, describe } from '@jest/globals';
import { classifyBreachSeverity } from '#app/application/classifyBreachSeverity.js';

describe('classifyBreachSeverity for ransomware listings', () => {
    test('an owned domain is CRITICAL', () => {
        expect(classifyBreachSeverity({ signal: 'ransomware_listing', assetKind: 'DOMAIN', ownership: 'owned' })).toBe('CRITICAL');
    });

    test('ownership defaults to owned', () => {
        expect(classifyBreachSeverity({ signal: 'ransomware_listing', assetKind: 'DOMAIN' })).toBe('CRITICAL');
    });

    test('a third-party domain is HIGH', () => {
        expect(classifyBreachSeverity({ signal: 'ransomware_listing', assetKind: 'DOMAIN', ownership: 'third_party' })).toBe('HIGH');
    });

    test('a keyword is HIGH', () => {
        expect(classifyBreachSeverity({ signal: 'ransomware_listing', assetKind: 'KEYWORD' })).toBe('HIGH');
    });

    test('without the signal nothing changes', () => {
        expect(classifyBreachSeverity({ assetKind: 'KEYWORD' })).toBe('LOW');
        expect(classifyBreachSeverity({ assetKind: 'DOMAIN' })).toBe('MEDIUM');
    });
});
