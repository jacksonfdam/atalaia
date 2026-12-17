/**
 * The leak-site source reads the landing page of each online ransomware leak
 * site the catalog lists, over Tor, as text, and turns a watched asset named
 * there into a ransomware listing by that group. Only the landing address is
 * ever requested, and a bounded number of sites per run, rotating.
 */
import { jest, test, expect, describe, beforeEach } from '@jest/globals';

const torConfigured = jest.fn(() => true);
const torFetchText = jest.fn();
jest.unstable_mockModule('#app/infrastructure/tor/torHttp.js', () => ({ torConfigured, torFetchText }));

const cursor = new Map();
const store = {
    listEntries: jest.fn(async () => []),
    loadCursor: jest.fn(async () => new Map(cursor)),
    stampUnits: jest.fn(async (_kind, keys) => { for (const k of keys) cursor.set(k, new Date(Date.now() + cursor.size)); }),
};
jest.unstable_mockModule('#app/infrastructure/darkweb/catalogStore.js', () => store);

const source = await import('#app/infrastructure/breach/sources/ransomwareLeakSites.js');

const KEYWORD = { id: 1, kind: 'KEYWORD', value: 'acme', reconEnabled: true };
const site = (n, name = `Group${n}`) => ({ name, url: `http://site${n}abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqr.onion/`, isOnion: true, status: 'ONLINE' });

beforeEach(() => {
    cursor.clear();
    jest.clearAllMocks();
    torConfigured.mockReturnValue(true);
    delete process.env.DARKWEB_LEAKSITE_MAX_PER_RUN;
});

describe('ransomwareLeakSites', () => {
    test('a watched name on a landing page is a listing by that group', async () => {
        store.listEntries.mockResolvedValue([site(1, 'LockBit 3.0')]);
        torFetchText.mockResolvedValue({ status: 200, finalUrl: site(1).url, title: 'Leaks', text: 'Latest: Globex Ltd — 4GB. Acme Corp — 120GB published in 3 days. Initech — 9GB' });
        const items = await source.fetch([KEYWORD]);
        expect(store.listEntries).toHaveBeenCalledWith({ category: 'ransomware_gang', status: 'ONLINE', onion: true });
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ signal: 'ransomware_listing', incidentKey: 'ransomware:lockbit30', ref: site(1).url });
        expect(items[0].incidentTitle).toMatch(/^Ransomware listing of .*Acme Corp — 120GB.* by LockBit 3\.0$/);
    });

    test('only the landing address is requested', async () => {
        store.listEntries.mockResolvedValue([site(1)]);
        torFetchText.mockResolvedValue({ status: 200, finalUrl: site(1).url, title: '', text: 'nothing here' });
        await source.fetch([KEYWORD]);
        expect(torFetchText.mock.calls.map(c => c[0])).toEqual([site(1).url]);
    });

    test('without Tor the source is unconfigured and fetches nothing', async () => {
        torConfigured.mockReturnValue(false);
        expect(await source.unconfiguredReason()).toMatch(/TOR_SOCKS_URL/);
        store.listEntries.mockResolvedValue([site(1)]);
        expect(await source.fetch([KEYWORD])).toEqual([]);
        expect(torFetchText).not.toHaveBeenCalled();
    });

    test('60 sites at 25 a run are all read in three runs', async () => {
        store.listEntries.mockResolvedValue(Array.from({ length: 60 }, (_, i) => site(i)));
        torFetchText.mockResolvedValue({ status: 200, finalUrl: '', title: '', text: '' });
        const read = new Set();
        for (let run = 0; run < 3; run++) {
            torFetchText.mockClear();
            await source.fetch([KEYWORD]);
            expect(torFetchText.mock.calls.length).toBeLessThanOrEqual(25);
            for (const [url] of torFetchText.mock.calls) read.add(url);
        }
        expect(read.size).toBe(60);
    });

    test('a site that fails or refuses does not stop the others', async () => {
        store.listEntries.mockResolvedValue([site(1), site(2, 'Akira')]);
        torFetchText
            .mockRejectedValueOnce(new Error('Socks5 proxy rejected connection - HostUnreachable'))
            .mockResolvedValueOnce({ status: 200, finalUrl: '', title: '', text: 'ACME industries' });
        const items = await source.fetch([KEYWORD]);
        expect(items).toHaveLength(1);
        expect(items[0].incidentKey).toBe('ransomware:akira');
    });

    test('a site that failed is not marked as read; one that was read is', async () => {
        store.listEntries.mockResolvedValue([site(1), site(2)]);
        torFetchText.mockRejectedValueOnce(new Error('HostUnreachable')).mockResolvedValueOnce({ status: 200, finalUrl: '', title: '', text: 'nothing' });
        await source.fetch([KEYWORD]);
        expect(store.stampUnits.mock.calls.flatMap(c => c[1])).toEqual([site(2).url]);
    });

    test('every site failing is an error, not an empty run', async () => {
        store.listEntries.mockResolvedValue([site(1), site(2)]);
        torFetchText.mockRejectedValue(new Error('Tor is down'));
        await expect(source.fetch([KEYWORD])).rejects.toThrow(/could be read/);
    });

    test('stops at its time budget and leaves the rest for the next run', async () => {
        store.listEntries.mockResolvedValue([site(1), site(2), site(3)]);
        let clock = 0;
        torFetchText.mockImplementation(async () => { clock += 600; return { status: 200, finalUrl: '', title: '', text: 'x' }; });
        await source.fetch([KEYWORD], { now: () => clock, budgetMs: 1000 });
        expect(torFetchText).toHaveBeenCalledTimes(2);
    });
});
