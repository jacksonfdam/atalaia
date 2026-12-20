import { jest } from '@jest/globals';

const post = jest.fn();
jest.unstable_mockModule('axios', () => ({ default: { post } }));
jest.unstable_mockModule('#app/infrastructure/notifiers/slackConfig.js', () => ({
    resolveSlackConfig: async () => ({ ready: true, webhookUrl: 'https://hooks.slack.test/x' }),
}));
jest.unstable_mockModule('#app/infrastructure/notifiers/teamsConfig.js', () => ({
    resolveTeamsConfig: async () => ({ ready: true, webhookUrl: 'https://teams.test/x' }),
}));
jest.unstable_mockModule('#app/infrastructure/notifiers/discordConfig.js', () => ({
    resolveDiscordConfig: async () => ({ ready: true, webhookUrl: 'https://discord.test/x' }),
}));
jest.unstable_mockModule('#app/infrastructure/notifiers/telegramConfig.js', () => ({
    resolveTelegramConfig: async () => ({ ready: false }),
}));

const { test, expect, describe, beforeEach } = await import('@jest/globals');
const { summarizeCheck, notifyReconCheck, summarize } = await import('#app/infrastructure/notifiers/reconNotify.js');

const check = (over = {}) => ({
    id: 7,
    assetValue: 'acme.com',
    checkId: 'takeover.dangling_provider',
    title: 'Subdomain points at a deleted third-party resource',
    subject: 'old.acme.com',
    severity: 'HIGH',
    verdict: 'confirmed',
    reason: null,
    evidence: { chain: ['old.acme.com', 'acme-old.azurewebsites.net'], target: 'acme-old.azurewebsites.net', proof: 'NXDOMAIN' },
    remediation: 'Delete the DNS record, or re-create the resource at the provider.',
    ...over,
});

beforeEach(() => post.mockReset());

describe('summarizeCheck', () => {
    test('lists severity, the check, the subject, the evidence and the fix', () => {
        const { title, text } = summarizeCheck(check());
        expect(title).toBe('Recon check — acme.com');
        expect(text).toContain('Severity: HIGH');
        expect(text).toContain('Check: Subdomain points at a deleted third-party resource');
        expect(text).toContain('Subject: old.acme.com');
        expect(text).toContain('old.acme.com → acme-old.azurewebsites.net');
        expect(text).toContain('Fix: Delete the DNS record, or re-create the resource at the provider.');
        expect(text).not.toContain('Note:');
    });

    test('an unverified check shows its reason', () => {
        const { text } = summarizeCheck(check({ verdict: 'unverified', reason: 'target does not exist; not verified' }));
        expect(text).toContain('Note: target does not exist; not verified');
    });
});

describe('notifyReconCheck', () => {
    test('sends to every configured channel, skips an unconfigured one, and isolates a failing one', async () => {
        post.mockImplementation(async url => {
            if (url.includes('discord')) throw new Error('503');
            return { status: 200 };
        });
        const sent = await notifyReconCheck(check());
        expect(sent).toEqual([
            { channel: 'slack', ok: true },
            { channel: 'teams', ok: true },
            { channel: 'discord', ok: false },
        ]);
        expect(post).toHaveBeenCalledTimes(3);
        expect(post.mock.calls[0][1].text).toContain('Subject: old.acme.com');
    });
});

describe('the dork finding alert is unchanged', () => {
    test('summarize still renders a finding the same way', () => {
        const finding = {
            id: 2, assetValue: 'acme.com', severity: 'HIGH', category: 'LEAKED_DATA', url: 'https://pastebin.com/x',
            provider: 'serpapi', evidenceHint: '•••• (9 chars)', remediation: 'Remove it.', verdict: 'match',
        };
        expect(summarize(finding).text).toBe(
            [
                '🟠 Recon exposure — acme.com',
                'Severity: HIGH',
                'Category: LEAKED_DATA',
                'URL: https://pastebin.com/x',
                'Provider: serpapi',
                'Evidence: •••• (9 chars)',
                'Fix: Remove it.',
            ].join('\n')
        );
    });
});
