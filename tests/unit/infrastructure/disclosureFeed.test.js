import { describe, test, expect } from '@jest/globals';

const { unconfiguredReason, fetch: fetchDisclosure } = await import(
    '#app/infrastructure/breach/sources/disclosureFeed.js'
);

describe('disclosureFeed connector (deferred placeholder)', () => {
    test('is always unconfigured with a clear reason, so it is listed but never collected', async () => {
        const reason = await unconfiguredReason();
        expect(reason).toMatch(/not yet implemented/i);
    });

    test('fetch returns nothing until implemented, never a silent clean result', async () => {
        expect(await fetchDisclosure([{ id: 1, kind: 'EMAIL', value: 'alice@acme.com' }])).toEqual([]);
    });
});
