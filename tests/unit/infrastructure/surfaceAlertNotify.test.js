import { jest } from '@jest/globals';

const post = jest.fn(async () => ({}));
jest.unstable_mockModule('axios', () => ({ default: { post } }));
jest.unstable_mockModule('#app/infrastructure/notifiers/slackConfig.js', () => ({ resolveSlackConfig: async () => ({ ready: true, webhookUrl: 'https://hooks.example/slack' }) }));
jest.unstable_mockModule('#app/infrastructure/notifiers/teamsConfig.js', () => ({ resolveTeamsConfig: async () => ({ ready: false }) }));
jest.unstable_mockModule('#app/infrastructure/notifiers/discordConfig.js', () => ({ resolveDiscordConfig: async () => ({ ready: false }) }));
jest.unstable_mockModule('#app/infrastructure/notifiers/telegramConfig.js', () => ({ resolveTelegramConfig: async () => ({ ready: false }) }));

const { summarizeSurfaceAlert, notifySurfaceAlert } = await import('#app/infrastructure/notifiers/reconNotify.js');

describe('summarizeSurfaceAlert', () => {
    test('a nameserver change lists both sides and says what it can mean', () => {
        const { title, text } = summarizeSurfaceAlert({ type: 'nameservers', assetValue: 'acme.com', added: ['evil.example.net'], removed: ['ns2.acme.com'] });
        expect(title).toBe('Nameservers changed — acme.com');
        expect(text).toContain('Added: evil.example.net');
        expect(text).toContain('Removed: ns2.acme.com');
        expect(text).toMatch(/hijack/i);
    });

    test('an unchanged side is left out', () => {
        const { text } = summarizeSurfaceAlert({ type: 'nameservers', assetValue: 'acme.com', added: ['a.net'], removed: [] });
        expect(text).not.toContain('Removed:');
    });

    test.each([
        [16, 'expires in 16 days'],
        [1, 'expires in 1 day'],
        [0, 'expires today'],
        [-3, 'expired 3 days ago'],
        [-1, 'expired 1 day ago'],
    ])('an expiry with %p days left says "%s"', (daysLeft, phrase) => {
        const { title, text } = summarizeSurfaceAlert({ type: 'expiry', assetValue: 'acme.com', date: '2027-01-05', daysLeft });
        expect(title).toBe('Domain expiry — acme.com');
        expect(text).toContain(phrase);
        expect(text).toContain('2027-01-05');
    });
});

describe('notifySurfaceAlert', () => {
    test('delivers the summary through the configured channels only', async () => {
        const results = await notifySurfaceAlert({ type: 'expiry', assetValue: 'acme.com', date: '2027-01-05', daysLeft: 16 });
        expect(results).toEqual([{ channel: 'slack', ok: true }]);
        expect(post).toHaveBeenCalledWith('https://hooks.example/slack', { text: expect.stringContaining('acme.com') }, expect.any(Object));
    });
});
