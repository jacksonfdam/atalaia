import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const warn = jest.fn();
const info = jest.fn();
jest.unstable_mockModule('#app/infrastructure/logger.js', () => ({
    default: { warn, info, error: jest.fn(), debug: jest.fn() },
}));

const { unconfiguredReason, fetch: fetchHibp } = await import('#app/infrastructure/breach/sources/hibp.js');
const { evaluateExposure } = await import('#app/application/breachExposure.js');

const originalFetch = globalThis.fetch;

beforeEach(() => {
    warn.mockReset();
    info.mockReset();
    delete process.env.HIBP_API_KEY;
    process.env.HIBP_RATE_LIMIT_MS = '0';
    globalThis.fetch = jest.fn();
});

afterEach(() => {
    delete process.env.HIBP_API_KEY;
    delete process.env.HIBP_RATE_LIMIT_MS;
    globalThis.fetch = originalFetch;
});

describe('hibp connector', () => {
    test('without a key, unconfiguredReason explains why and fetch degrades to []', async () => {
        expect(await unconfiguredReason()).toMatch(/HIBP API key/i);
        const items = await fetchHibp([{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }]);
        expect(items).toEqual([]);
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('queries breachedaccount for EMAIL with hibp-api-key and User-Agent: Atalaia', async () => {
        process.env.HIBP_API_KEY = 'hibp-secret-key';
        expect(await unconfiguredReason()).toBeNull();

        globalThis.fetch.mockResolvedValue({
            status: 200,
            ok: true,
            json: async () => [
                { Name: 'Adobe', Title: 'Adobe', BreachDate: '2013-10-04' },
                { Name: 'LinkedIn', Title: 'LinkedIn', BreachDate: '2012-05-05' },
            ],
        });

        const assets = [{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }];
        const items = await fetchHibp(assets);

        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        const [url, init] = globalThis.fetch.mock.calls[0];
        expect(url).toBe('https://haveibeenpwned.com/api/v3/breachedaccount/alice%40acme.com?truncateResponse=false');
        expect(init.headers['hibp-api-key']).toBe('hibp-secret-key');
        expect(init.headers['User-Agent']).toBe('Atalaia');

        expect(items).toHaveLength(2);
        const findings = evaluateExposure(assets, items, { sourceName: 'hibp', sourceTier: 'standard' });
        expect(findings).toHaveLength(2);
        for (const finding of findings) {
            expect(finding.verdict).toBe('match');
            expect(finding.severity).toBe('MEDIUM');
            expect(finding.secret).toBeNull();
            expect(JSON.stringify(finding)).not.toContain('hibp-secret-key');
        }
    });

    test('treats 404 as clean (no hit)', async () => {
        process.env.HIBP_API_KEY = 'hibp-secret-key';
        globalThis.fetch.mockResolvedValue({ status: 404, ok: false });

        const items = await fetchHibp([{ id: 1, kind: 'EMAIL', value: 'clean@acme.com' }]);
        expect(items).toEqual([]);
    });

    test('honours Retry-After on 429 and retries once', async () => {
        process.env.HIBP_API_KEY = 'hibp-secret-key';
        globalThis.fetch
            .mockResolvedValueOnce({
                status: 429,
                ok: false,
                headers: { get: name => (name.toLowerCase() === 'retry-after' ? '0' : null) },
            })
            .mockResolvedValueOnce({
                status: 200,
                ok: true,
                json: async () => [{ Name: 'ExampleBreach', BreachDate: '2024-01-01' }],
            });

        const items = await fetchHibp([{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }]);
        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
        expect(items).toHaveLength(1);
    });

    test('queries breacheddomain for DOMAIN/EMAIL_PATTERN and skips cleanly on 403', async () => {
        process.env.HIBP_API_KEY = 'hibp-secret-key';
        globalThis.fetch
            .mockResolvedValueOnce({
                status: 200,
                ok: true,
                json: async () => ({ bob: ['Adobe', 'Dropbox'] }),
            })
            .mockResolvedValueOnce({ status: 403, ok: false });

        const assets = [
            { id: 1, kind: 'EMAIL_PATTERN', value: '*@acme.com' },
            { id: 2, kind: 'DOMAIN', value: 'other.com' },
            { id: 3, kind: 'DOMAIN', value: 'third.com' },
        ];

        const items = await fetchHibp(assets);
        expect(globalThis.fetch).toHaveBeenCalledTimes(2); // third.com skipped after 403
        expect(items).toHaveLength(1);
        expect(items[0].text).toContain('bob@acme.com');
        expect(info).toHaveBeenCalled();

        const findings = evaluateExposure(assets, items, { sourceName: 'hibp', sourceTier: 'standard' });
        expect(findings).toHaveLength(1);
        expect(findings[0].severity).toBe('MEDIUM');
        expect(findings[0].assetId).toBe(1);
    });
});
