/**
 * RansomLook has no victim search, so the source reads its recent posts once a
 * run and matches every monitored domain and opted-in keyword locally.
 */
import { jest } from '@jest/globals';

const requestJson = jest.fn();
jest.unstable_mockModule('#app/infrastructure/breach/sources/vendorClient.js', () => ({ requestJson }));

const { test, expect, describe, beforeEach } = await import('@jest/globals');
const source = await import('#app/infrastructure/breach/sources/ransomLook.js');

const POSTS = [
    { post_title: 'acme.com', group_name: 'Akira', discovered: '2026-12-16 10:00:00', link: 'topic.php?id=1' },
    { post_title: 'Acmeville Bakery', group_name: 'Play', discovered: '2026-12-16 11:00:00' },
    { post_title: 'Beta Logistics', group_name: 'Qilin', discovered: '2026-12-16 12:00:00' },
];

beforeEach(() => requestJson.mockReset());

describe('ransomLook', () => {
    test('needs no key to be configured', async () => {
        expect(await source.unconfiguredReason()).toBeNull();
    });

    test('reads the recent posts once, whatever the number of assets', async () => {
        requestJson.mockResolvedValue(POSTS);
        await source.fetch([{ id: 1, kind: 'DOMAIN', value: 'acme.com' }, { id: 2, kind: 'KEYWORD', value: 'beta', reconEnabled: true }]);
        expect(requestJson).toHaveBeenCalledTimes(1);
        expect(requestJson.mock.calls[0][1]).toBe('https://www.ransomlook.io/api/recent/200');
    });

    test('keeps posts that name a domain or an opted-in keyword', async () => {
        requestJson.mockResolvedValue(POSTS);
        const items = await source.fetch([
            { id: 1, kind: 'DOMAIN', value: 'acme.com' },
            { id: 2, kind: 'KEYWORD', value: 'beta', reconEnabled: true },
            { id: 3, kind: 'KEYWORD', value: 'qilin', reconEnabled: false },
        ]);
        expect(items.map(i => i.incidentKey).sort()).toEqual(['ransomware:akira', 'ransomware:qilin']);
        expect(items.every(i => i.signal === 'ransomware_listing')).toBe(true);
    });

    test('points each item at the group page on RansomLook, not a relative onion path', async () => {
        requestJson.mockResolvedValue(POSTS.slice(0, 1));
        const [item] = await source.fetch([{ id: 1, kind: 'DOMAIN', value: 'acme.com' }]);
        expect(item.ref).toBe('https://www.ransomlook.io/group/Akira');
    });

    test('an API failure yields no items and does not throw', async () => {
        requestJson.mockRejectedValue(new Error('ransomlook responded 503'));
        expect(await source.fetch([{ id: 1, kind: 'DOMAIN', value: 'acme.com' }])).toEqual([]);
    });
});
