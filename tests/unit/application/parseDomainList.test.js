import { describe, test, expect } from '@jest/globals';

const { parseDomainList, normalizeDomain } = await import('#app/application/parseDomainList.js');

describe('parseDomainList', () => {
    test('accepts newlines, commas and semicolons and dedupes case-insensitively', () => {
        const { domains } = parseDomainList('a.com\nb.com, A.com;c.org');
        expect(domains).toEqual(['a.com', 'b.com', 'c.org']);
    });

    test('reduces URLs, wildcards, ports and trailing dots to the host', () => {
        expect(normalizeDomain('https://Www.Example.com:8443/path?q=1')).toBe('www.example.com');
        expect(normalizeDomain('*.example.com')).toBe('example.com');
        expect(normalizeDomain('example.com.')).toBe('example.com');
    });

    test('reports entries that are not hostnames instead of dropping them', () => {
        const { domains, invalid } = parseDomainList(['ok.com', 'not a domain!', 'localhost', '1.2.3.4']);
        expect(domains).toEqual(['ok.com']);
        expect(invalid).toEqual(['not a domain!', 'localhost', '1.2.3.4']);
    });
});
