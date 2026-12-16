import { test, expect } from '@jest/globals';
import { parseAssetList, detectKind } from '#app/application/parseAssetList.js';

test('detectKind reads shape: email pattern, email, IP, domain', () => {
    expect(detectKind('*@acme.com')).toBe('EMAIL_PATTERN');
    expect(detectKind('ceo@acme.com')).toBe('EMAIL');
    expect(detectKind('192.168.1.1')).toBe('IP_ADDRESS');
    expect(detectKind('2001:db8::1')).toBe('IP_ADDRESS');
    expect(detectKind('acme.com')).toBe('DOMAIN');
});

test('splits on newlines, commas and semicolons and trims', () => {
    const entries = parseAssetList('acme.com\n foo.com , bar.com ; baz.com');
    expect(entries.map(e => e.value)).toEqual(['acme.com', 'foo.com', 'bar.com', 'baz.com']);
});

test('drops blanks and collapses case-insensitive duplicates', () => {
    const entries = parseAssetList('acme.com\n\nACME.com\n  \nfoo.com');
    expect(entries.map(e => e.value)).toEqual(['acme.com', 'foo.com']);
});

test('auto-detects a mixed list per value', () => {
    const entries = parseAssetList('acme.com\nceo@acme.com\n*@acme.com\n10.0.0.1');
    expect(entries).toEqual([
        { kind: 'DOMAIN', value: 'acme.com' },
        { kind: 'EMAIL', value: 'ceo@acme.com' },
        { kind: 'EMAIL_PATTERN', value: '*@acme.com' },
        { kind: 'IP_ADDRESS', value: '10.0.0.1' },
    ]);
});

test('an explicit kind applies to every entry', () => {
    const entries = parseAssetList('alice\nbob', 'USERNAME');
    expect(entries).toEqual([
        { kind: 'USERNAME', value: 'alice' },
        { kind: 'USERNAME', value: 'bob' },
    ]);
});

test('AUTO is the same as omitting the kind', () => {
    expect(parseAssetList('ceo@acme.com', 'AUTO')).toEqual([{ kind: 'EMAIL', value: 'ceo@acme.com' }]);
});

test('empty or blank text yields no entries', () => {
    expect(parseAssetList('')).toEqual([]);
    expect(parseAssetList('  \n , ; ')).toEqual([]);
    expect(parseAssetList(null)).toEqual([]);
});
