import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const warn = jest.fn();
jest.unstable_mockModule('#app/infrastructure/logger.js', () => ({
    default: { warn, info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { unconfiguredReason, fetch: fetchPwned } = await import('#app/infrastructure/breach/sources/pwnedPasswords.js');
const { evaluateExposure } = await import('#app/application/breachExposure.js');

// SHA-1("password") = 5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8
const SHA1_HASH = '5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8';
const SHA1_PREFIX = '5BAA6';
const SHA1_SUFFIX = '1E4C9B93F3F0682250B6CF8331B7EE68FD8';

// NTLM("password") = 8846f7eaee8fb117ad06bdd830b7586c
const NTLM_HASH = '8846f7eaee8fb117ad06bdd830b7586c';
const NTLM_PREFIX = '8846F';
const NTLM_SUFFIX = '7EAEE8FB117AD06BDD830B7586C';

const originalFetch = globalThis.fetch;

beforeEach(() => {
    warn.mockReset();
    globalThis.fetch = jest.fn();
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe('pwnedPasswords connector', () => {
    test('unconfiguredReason is always null', () => {
        expect(unconfiguredReason()).toBeNull();
    });

    test('sends only the 5-char prefix with Add-Padding and generic User-Agent', async () => {
        globalThis.fetch.mockResolvedValue({
            status: 200,
            ok: true,
            text: async () => `${SHA1_SUFFIX}:3861493\r\n00000000000000000000000000000000000:0\r\n`,
        });

        const items = await fetchPwned([{ id: 1, kind: 'HASH', value: SHA1_HASH }]);

        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        const [url, init] = globalThis.fetch.mock.calls[0];
        expect(url).toBe(`https://api.pwnedpasswords.com/range/${SHA1_PREFIX}`);
        expect(url.toLowerCase()).not.toContain(SHA1_HASH);
        expect(url).not.toContain(SHA1_SUFFIX);
        expect(init.headers['Add-Padding']).toBe('true');
        expect(init.headers['User-Agent']).toBe('Atalaia');

        expect(items).toHaveLength(1);
        expect(items[0].recordCount).toBe(3861493);
        expect(items[0].ref).toBe(`https://api.pwnedpasswords.com/range/${SHA1_PREFIX}`);
        expect(items[0].reason).toContain('3861493');
    });

    test('integrates with evaluateExposure to produce HIGH severity match with count in reason', async () => {
        globalThis.fetch.mockResolvedValue({
            status: 200,
            ok: true,
            text: async () => `${SHA1_SUFFIX}:42\r\n`,
        });

        const assets = [{ id: 10, kind: 'HASH', value: SHA1_HASH }];
        const items = await fetchPwned(assets);
        const findings = evaluateExposure(assets, items, { sourceName: 'pwnedpasswords', sourceTier: 'standard' });

        expect(findings).toHaveLength(1);
        expect(findings[0].verdict).toBe('match');
        expect(findings[0].severity).toBe('HIGH');
        expect(findings[0].secret).toBe('hash');
        expect(findings[0].reason).toContain('42');
        expect(findings[0].evidenceHint).toContain('••••');
    });

    test('supports 32-hex NTLM hashes via ?mode=ntlm', async () => {
        globalThis.fetch.mockResolvedValue({
            status: 200,
            ok: true,
            text: async () => `${NTLM_SUFFIX}:12\r\n`,
        });

        const items = await fetchPwned([{ id: 2, kind: 'HASH', value: NTLM_HASH }]);

        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        const [url] = globalThis.fetch.mock.calls[0];
        expect(url).toBe(`https://api.pwnedpasswords.com/range/${NTLM_PREFIX}?mode=ntlm`);
        expect(items).toHaveLength(1);
        expect(items[0].recordCount).toBe(12);
        expect(items[0].reason).toContain('NTLM');
    });

    test('ignores padded zero-count entries and 404 responses', async () => {
        globalThis.fetch
            .mockResolvedValueOnce({
                status: 200,
                ok: true,
                text: async () => `${SHA1_SUFFIX}:0\r\n`,
            })
            .mockResolvedValueOnce({
                status: 404,
                ok: false,
            });

        const items = await fetchPwned([
            { id: 1, kind: 'HASH', value: SHA1_HASH },
            { id: 2, kind: 'HASH', value: NTLM_HASH },
        ]);
        expect(items).toEqual([]);
    });

    test('skips non-HASH assets and unsupported hash lengths without network calls', async () => {
        const items = await fetchPwned([
            { id: 1, kind: 'EMAIL', value: 'alice@acme.com' },
            { id: 2, kind: 'DOMAIN', value: 'acme.com' },
            { id: 3, kind: 'HASH', value: 'a'.repeat(64) }, // SHA-256 not supported by Pwned Passwords
        ]);

        expect(globalThis.fetch).not.toHaveBeenCalled();
        expect(items).toEqual([]);
    });

    test('isolates per-asset errors and never logs the full hash or suffix', async () => {
        globalThis.fetch
            .mockRejectedValueOnce(new Error('network down'))
            .mockRejectedValueOnce(new Error('network down'))
            .mockResolvedValueOnce({
                status: 200,
                ok: true,
                text: async () => `${NTLM_SUFFIX}:5\r\n`,
            });

        const items = await fetchPwned([
            { id: 1, kind: 'HASH', value: SHA1_HASH },
            { id: 2, kind: 'HASH', value: NTLM_HASH },
        ]);

        expect(items).toHaveLength(1);
        expect(items[0].recordCount).toBe(5);
        expect(warn).toHaveBeenCalled();
        const logged = JSON.stringify(warn.mock.calls);
        expect(logged.toLowerCase()).not.toContain(SHA1_HASH);
        expect(logged).not.toContain(SHA1_SUFFIX);
    });
});
