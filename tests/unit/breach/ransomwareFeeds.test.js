/**
 * The ransomware RSS source follows the feeds deepdarkCTI lists next to each
 * ransomware group, through the network guard, and turns posts that name a
 * watched asset into ransomware listings. Onion feeds wait for Tor.
 */
import { jest } from '@jest/globals';

const listEntries = jest.fn();
const guardedFetch = jest.fn();
jest.unstable_mockModule('#app/infrastructure/darkweb/catalogStore.js', () => ({ listEntries }));
jest.unstable_mockModule('#app/infrastructure/darkweb/catalogUrlGuard.js', () => ({ guardedFetch }));
const torConfigured = jest.fn(() => false);
const torFetchFeed = jest.fn();
jest.unstable_mockModule('#app/infrastructure/tor/torHttp.js', () => ({ torConfigured, torFetchFeed }));

const { test, expect, describe, beforeEach } = await import('@jest/globals');
const source = await import('#app/infrastructure/breach/sources/ransomwareFeeds.js');

const rss = titles => `<?xml version="1.0"?><rss version="2.0"><channel><title>x</title>${titles
    .map(t => `<item><title>${t}</title><link>http://leak.onion/${encodeURIComponent(t)}</link></item>`)
    .join('')}</channel></rss>`;

const WEB = { name: 'LockBit', rssUrl: 'https://feeds.example/lockbit.xml', guardRejection: null };
const ONION = { name: 'Akira', rssUrl: 'http://akira.onion/feed', guardRejection: null };
const REFUSED = { name: 'Bad', rssUrl: 'https://internal.example/feed', guardRejection: 'resolves to a private or internal address' };
const KEYWORD = { id: 2, kind: 'KEYWORD', value: 'acme', reconEnabled: true };

beforeEach(() => {
    listEntries.mockReset();
    guardedFetch.mockReset();
    torFetchFeed.mockReset();
    torConfigured.mockReturnValue(false);
});

describe('ransomwareFeeds', () => {
    test('reads only ransomware catalog rows that have a feed', async () => {
        listEntries.mockResolvedValue([WEB, { name: 'NoFeed', rssUrl: null }]);
        guardedFetch.mockResolvedValue({ status: 200, body: rss([]) });
        await source.fetch([KEYWORD]);
        expect(listEntries).toHaveBeenCalledWith({ category: 'ransomware_gang' });
        expect(guardedFetch).toHaveBeenCalledTimes(1);
        expect(guardedFetch.mock.calls[0][0]).toBe('https://feeds.example/lockbit.xml');
    });

    test('a post that names a watched asset is a listing by the catalog group', async () => {
        listEntries.mockResolvedValue([WEB]);
        guardedFetch.mockResolvedValue({ status: 200, body: rss(['Acme Corp', 'Other Ltd']) });
        const items = await source.fetch([KEYWORD]);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ signal: 'ransomware_listing', incidentKey: 'ransomware:lockbit', incidentTitle: 'Ransomware listing of Acme Corp by LockBit' });
    });

    test('onion feeds are skipped without Tor, and a refused feed is never fetched', async () => {
        listEntries.mockResolvedValue([WEB, ONION, REFUSED]);
        guardedFetch.mockResolvedValue({ status: 200, body: rss([]) });
        await source.fetch([KEYWORD]);
        expect(guardedFetch.mock.calls.map(c => c[0])).toEqual(['https://feeds.example/lockbit.xml']);
    });

    test('a feed that fails does not stop the others', async () => {
        listEntries.mockResolvedValue([{ ...WEB, name: 'First' }, WEB]);
        guardedFetch.mockRejectedValueOnce(new Error('body larger than 2097152 bytes'));
        guardedFetch.mockResolvedValueOnce({ status: 200, body: rss(['ACME']) });
        const items = await source.fetch([KEYWORD]);
        expect(items).toHaveLength(1);
    });

    test('nothing is fetched when nothing is watched', async () => {
        listEntries.mockResolvedValue([WEB]);
        expect(await source.fetch([{ id: 1, kind: 'EMAIL', value: 'a@b.com' }])).toEqual([]);
        expect(guardedFetch).not.toHaveBeenCalled();
    });

    test('with Tor, onion feeds are read through it', async () => {
        torConfigured.mockReturnValue(true);
        listEntries.mockResolvedValue([ONION]);
        torFetchFeed.mockResolvedValue(rss(['Acme Holdings']));
        const items = await source.fetch([KEYWORD]);
        expect(torFetchFeed).toHaveBeenCalledWith('http://akira.onion/feed');
        expect(guardedFetch).not.toHaveBeenCalled();
        expect(items[0].incidentKey).toBe('ransomware:akira');
    });
});

