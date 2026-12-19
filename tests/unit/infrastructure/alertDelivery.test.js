import { deliver, ALERT_CHANNELS } from '../../../src/infrastructure/notifiers/alertDelivery.js';

/**
 * The record of which channels an alert reached: configured channels only, a
 * failed send kept as a failure, a rejected sender never lost.
 */
describe('deliver', () => {
    test('lists configured channels with their outcome and skips unconfigured ones', async () => {
        const result = await deliver({
            slack: Promise.resolve(true),
            teams: Promise.resolve(undefined),
            discord: Promise.resolve(false),
            telegram: Promise.resolve(true),
        });
        expect(result).toEqual([
            { channel: 'slack', ok: true },
            { channel: 'discord', ok: false },
            { channel: 'telegram', ok: true },
        ]);
    });

    test('a sender that rejects counts as a failed send', async () => {
        const result = await deliver({ slack: Promise.reject(new Error('boom')) });
        expect(result).toEqual([{ channel: 'slack', ok: false }]);
    });

    test('nothing configured means an empty record, not an unknown one', async () => {
        expect(await deliver({ slack: Promise.resolve(undefined) })).toEqual([]);
    });

    test('the channel list is the four instant-alert channels', () => {
        expect(ALERT_CHANNELS).toEqual(['slack', 'teams', 'discord', 'telegram']);
    });
});
