/**
 * Previewing one investigation result: hidden unless both switches are on,
 * only for an address that investigation already found, fetched over Tor,
 * masked and capped, withheld on an abuse-filter match, and never stored.
 */
import { jest } from '@jest/globals';

jest.unstable_mockModule('axios', () => ({ default: { post: jest.fn(), get: jest.fn() } }));

const torFetchText = jest.fn();
const torConfigured = jest.fn(() => true);
class TorError extends Error {}
jest.unstable_mockModule('#app/infrastructure/tor/torHttp.js', () => ({
    torConfigured,
    torFetchText,
    torFetchHtml: jest.fn(),
    torFetchFeed: jest.fn(),
    torCheck: jest.fn(async () => ({ ok: false })),
    torHealth: jest.fn(async () => ({ status: 'off' })),
    TorNotConfiguredError: TorError,
    OnionOnlyError: TorError,
    RedirectRefusedError: TorError,
    BodyTooLargeError: TorError,
    NotTextError: TorError,
    HttpStatusError: TorError,
}));

const { test, expect, beforeAll, afterAll, beforeEach } = await import('@jest/globals');
const request = (await import('supertest')).default;
const {
    describeWithDatabase: describe,
    hasDatabase,
    useSchema,
    setUpSchema,
    tearDownSchema,
    truncateAll,
} = await import('../../helpers/postgres.js');
const { listening, closeServer } = await import('../../helpers/server.js');

const { schema } = useSchema('darkweb_preview_api');
process.env.API_KEY = 'test-api-key';
process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key';

const cache = await import('#app/infrastructure/cache/postgresCache.js');
const { createApp } = await import('#app/interface/http/createApp.js');
const { invalidateSettings } = await import('#app/infrastructure/settings.js');
const store = await import('#app/infrastructure/darkweb/investigationStore.js');

const KEY = { 'X-API-Key': 'test-api-key' };
const BASE = '/api/v1/darkweb/investigations';
const U = 'http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuv.onion/leak';
let app;

async function seeded() {
    const { id } = await store.create({ query: 'acme', preset: 'threat_intel' });
    await store.update(id, { status: 'ok', results: [{ url: U, title: 'Leak', snippet: '', engine: 'Torgle', hostLabel: null }] });
    return id;
}
const preview = (id, url) => request(app).post(`${BASE}/${id}/preview`).set(KEY).send({ url });

beforeAll(async () => {
    if (!hasDatabase) return;
    await setUpSchema(schema);
    await cache.initializeDatabase();
    app = await listening(createApp(cache));
});
afterAll(async () => {
    if (!hasDatabase) return;
    await closeServer(app);
    await tearDownSchema(schema);
});
beforeEach(async () => {
    if (!hasDatabase) return;
    await truncateAll();
    process.env.DARKWEB_INVESTIGATIONS_ENABLED = 'true';
    process.env.DARKWEB_PREVIEW_ENABLED = 'true';
    invalidateSettings();
    torFetchText.mockReset();
    torConfigured.mockReturnValue(true);
});

describe('investigation result preview', () => {
    test('is 404 while previews are off', async () => {
        delete process.env.DARKWEB_PREVIEW_ENABLED;
        invalidateSettings();
        expect((await preview(await seeded(), U)).status).toBe(404);
        expect(torFetchText).not.toHaveBeenCalled();
    });

    test('is 404 while investigations are off', async () => {
        const id = await seeded();
        delete process.env.DARKWEB_INVESTIGATIONS_ENABLED;
        invalidateSettings();
        expect((await preview(id, U)).status).toBe(404);
    });

    test('refuses a URL that is not one of the investigation\'s results', async () => {
        const id = await seeded();
        expect((await preview(id, 'http://other234567abcdefghijklmnopqrstuvwxyzabcdefghijklmnop.onion/')).status).toBe(404);
        expect((await preview(id, undefined)).status).toBe(404);
        expect((await preview(9999, U)).status).toBe(404);
        expect(torFetchText).not.toHaveBeenCalled();
    });

    test('refuses a URL that only resembles a stored result', async () => {
        const id = await seeded();
        expect((await preview(id, `${U}/`)).status).toBe(404);
        expect((await preview(id, U.replace('abcdefghij', 'ABCDEFGHIJ'))).status).toBe(404);
        expect(torFetchText).not.toHaveBeenCalled();
    });

    test('is 409 when Tor is not configured', async () => {
        torConfigured.mockReturnValue(false);
        expect((await preview(await seeded(), U)).status).toBe(409);
        expect(torFetchText).not.toHaveBeenCalled();
    });

    test('returns the page text capped at 2,000 characters and masked', async () => {
        torFetchText.mockResolvedValue({ status: 200, finalUrl: `${U}/index`, title: 'Leak board', text: `contact john@acme.com ${'word '.repeat(1000)}` });
        const res = await preview(await seeded(), U);
        expect(res.status).toBe(200);
        expect(res.body.title).toBe('Leak board');
        expect(res.body.finalUrl).toBe(`${U}/index`);
        expect(res.body.text.length).toBeLessThanOrEqual(2000);
        expect(res.body.text).toContain('j•••@acme.com');
        expect(res.body.text).not.toContain('john@');
        expect(torFetchText).toHaveBeenCalledWith(U);
    });

    test('masks credentials in the address the page ended at', async () => {
        torFetchText.mockResolvedValue({ status: 200, finalUrl: `${U}/login?email=john@acme.com`, title: 'Leak', text: 'a page' });
        const res = await preview(await seeded(), U);
        expect(res.status).toBe(200);
        expect(res.body.finalUrl).toBe(`${U}/login?email=j•••@acme.com`);
    });

    test('withholds a page whose text matches the abuse filter', async () => {
        torFetchText.mockResolvedValue({ status: 200, finalUrl: U, title: 'Archive', text: 'jailbait collection' });
        const res = await preview(await seeded(), U);
        expect(res.status).toBe(422);
        expect(res.body).toEqual({ withheld: true });
    });

    test('a fetch error is 502 with its message', async () => {
        torFetchText.mockRejectedValue(new Error('not text'));
        const res = await preview(await seeded(), U);
        expect(res.status).toBe(502);
        expect(res.body.error).toBe('not text');
    });

    test('writes nothing', async () => {
        const id = await seeded();
        const before = await store.get(id);
        torFetchText.mockResolvedValue({ status: 200, finalUrl: U, title: 'Leak', text: 'a page' });
        expect((await preview(id, U)).status).toBe(200);
        expect(await store.get(id)).toEqual(before);
    });
});
