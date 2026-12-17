import { describe, test, expect } from '@jest/globals';

const { evaluateAssetMatch, extractCredential, maskLine, levenshtein } = await import('#app/application/assetMatch.js');

/**
 * The verdict a monitored asset gets against a piece of collected content.
 * Nothing unverified is claimed: a clear hit is `match`, a plausible-but-weak
 * one is `unverified`, everything else is `no_match`.
 */

describe('domain', () => {
    const asset = { kind: 'DOMAIN', value: 'acme.com' };

    test.each([
        ['leak of acme.com users', 'match'],
        ['admin@acme.com:pw', 'match'],
        ['portal.acme.com breached', 'match'],
    ])('%j → %s', (text, verdict) => {
        expect(evaluateAssetMatch(asset, text).verdict).toBe(verdict);
    });

    test.each(['notacme.com dump', 'acme.community forum', 'unrelated text'])(
        '%j does not match a lookalike',
        text => {
            expect(evaluateAssetMatch(asset, text).verdict).toBe('no_match');
        }
    );
});

describe('email and pattern', () => {
    test('exact email matches', () => {
        expect(evaluateAssetMatch({ kind: 'EMAIL', value: 'ceo@acme.com' }, 'ceo@acme.com:secret').verdict).toBe('match');
    });

    test('email pattern matches any local part at the domain', () => {
        const asset = { kind: 'EMAIL_PATTERN', value: '*@acme.com' };
        expect(evaluateAssetMatch(asset, 'bob@acme.com found').verdict).toBe('match');
        expect(evaluateAssetMatch(asset, 'bob@other.com found').verdict).toBe('no_match');
    });
});

describe('ip address', () => {
    test('exact IPv4 matches', () => {
        expect(evaluateAssetMatch({ kind: 'IP_ADDRESS', value: '192.168.1.1' }, 'login from 192.168.1.1 flagged').verdict).toBe('match');
    });

    test('IPv4 does not match a longer prefix', () => {
        const asset = { kind: 'IP_ADDRESS', value: '192.168.1.1' };
        expect(evaluateAssetMatch(asset, 'range 192.168.1.10 scanned').verdict).toBe('no_match');
        expect(evaluateAssetMatch(asset, 'octet 10.192.168.1.1 noise').verdict).toBe('no_match');
    });

    test('exact IPv6 matches and ignores a longer prefix', () => {
        const asset = { kind: 'IP_ADDRESS', value: '2001:db8::1' };
        expect(evaluateAssetMatch(asset, 'host 2001:db8::1 seen').verdict).toBe('match');
        expect(evaluateAssetMatch(asset, 'host 2001:db8::1a seen').verdict).toBe('no_match');
    });
});

describe('hash and username', () => {
    test('hash matches case-insensitively, bounded', () => {
        const hash = '5f4dcc3b5aa765d61d8327deb882cf99';
        expect(evaluateAssetMatch({ kind: 'HASH', value: hash }, `pw=${hash.toUpperCase()}`).verdict).toBe('match');
    });

    test('a long username matches on a word boundary', () => {
        expect(evaluateAssetMatch({ kind: 'USERNAME', value: 'acme_admin' }, 'user acme_admin leaked').verdict).toBe('match');
    });

    test('a short username is unverified, not claimed', () => {
        const result = evaluateAssetMatch({ kind: 'USERNAME', value: 'joe' }, 'joe was here');
        expect(result.verdict).toBe('unverified');
        expect(result.reason).toMatch(/too short/);
    });
});

describe('fuzzy keyword', () => {
    test('a near-miss of a long keyword is unverified', () => {
        const result = evaluateAssetMatch({ kind: 'KEYWORD', value: 'atlasproject' }, 'the atlasprojekt roadmap');
        expect(result.verdict).toBe('unverified');
        expect(result.matchKind).toBe('fuzzy');
    });

    test('an exact keyword is a match', () => {
        expect(evaluateAssetMatch({ kind: 'KEYWORD', value: 'atlasproject' }, 'atlasproject roadmap').verdict).toBe('match');
    });
});

describe('credentials', () => {
    test('a plaintext credential is detected and masked', () => {
        const result = evaluateAssetMatch({ kind: 'EMAIL', value: 'you@acme.com' }, 'you@acme.com:hunter2');
        expect(result.secret).toBe('plaintext');
        expect(result.evidenceHint).toContain('••••');
        expect(result.evidenceHint).not.toContain('hunter2');
    });

    test('a hashed credential is classified as a hash', () => {
        const result = evaluateAssetMatch(
            { kind: 'EMAIL', value: 'you@acme.com' },
            'you@acme.com:5f4dcc3b5aa765d61d8327deb882cf99'
        );
        expect(result.secret).toBe('hash');
    });

    test('extractCredential returns null without a separator', () => {
        expect(extractCredential('you@acme.com was seen', 'you@acme.com')).toBeNull();
    });

    test('maskLine hides the secret', () => {
        expect(maskLine('you@acme.com:topsecret', 'you@acme.com')).not.toContain('topsecret');
    });
});

describe('levenshtein', () => {
    test('bounded distance', () => {
        expect(levenshtein('atlas', 'atlas')).toBe(0);
        expect(levenshtein('atlas', 'atals', 1)).toBeLessThanOrEqual(2);
        expect(levenshtein('atlas', 'zzzzz', 1)).toBeGreaterThan(1);
    });
});

describe('domain look-alike suffixes', () => {
    const asset = { id: 1, kind: 'DOMAIN', value: 'acme.com' };
    test.each(['acme.com.au', 'acme.com.br', 'www.acme.com.evil.net'])('%s is another domain', text => {
        expect(evaluateAssetMatch(asset, `listed: ${text}`).verdict).not.toBe('match');
    });
    test.each(['acme.com', 'mail.acme.com', 'see acme.com.', 'acme.com, then'])('"%s" still matches', text => {
        expect(evaluateAssetMatch(asset, text).verdict).toBe('match');
    });
});
