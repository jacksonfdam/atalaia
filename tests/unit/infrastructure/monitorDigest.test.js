/**
 * The digest renderers draw the Breach Monitor and Recon Monitor sections:
 * summary and escaped rows, nothing when the section is absent.
 */
import { test, expect, describe } from '@jest/globals';
import { formatReportHtmlProfessional, formatReportHtmlMinimal } from '#app/infrastructure/notifiers/emailTemplates.js';
import { buildDigestMessage } from '#app/infrastructure/notifiers/telegramDigest.js';

const base = {
    generatedAt: '2026-12-17T12:00:00Z',
    windowDays: 7,
    since: '2026-12-10T12:00:00Z',
    scoped: false,
    totalCount: 0,
    affecting: { count: 0, openCount: 0, repositories: [] },
    infrastructure: { count: 0, shown: 0, vulnerabilities: [], openCount: 0 },
    other: { count: 0, shown: 0, vulnerabilities: [] },
    dependencies: { count: 0, repositories: [] },
    darkweb: null,
    openTotal: 0,
    openBySeverity: {},
};
const busy = {
    ...base,
    breach: {
        quiet: false, summary: '1 new breach incident, 1 still open', count: 1, openCount: 1, bySeverity: {},
        items: [{ id: 1, title: 'Credentials for <acme.com> in combolist', severity: 'CRITICAL', status: 'OPEN' }],
    },
    recon: {
        quiet: false, summary: '1 new recon finding, 1 still open', count: 1, openCount: 1, bySeverity: {},
        items: [{ id: 2, url: 'https://acme.com/backup/config.old', severity: 'HIGH', status: 'OPEN' }],
    },
};

describe('monitor sections in the digests', () => {
    test.each([['professional', formatReportHtmlProfessional], ['minimal', formatReportHtmlMinimal]])('%s email', (_name, render) => {
        const html = render(busy);
        expect(html).toContain('Breach Monitor');
        expect(html).toContain('Credentials for &lt;acme.com&gt; in combolist');
        expect(html).toContain('Recon Monitor');
        expect(html).toContain('https://acme.com/backup/config.old');
        expect(html).not.toContain('href="https://acme.com/backup');
    });

    test('emails leave the sections out when the monitors are off', () => {
        const html = formatReportHtmlProfessional({ ...base, breach: null, recon: null });
        expect(html).not.toContain('Breach Monitor');
        expect(html).not.toContain('Recon Monitor');
    });

    test('Telegram digest lists both, and a breach incident alone is worth sending', () => {
        const message = buildDigestMessage(busy);
        expect(message.text).toContain('Breach Monitor:</b> 1 new breach incident, 1 still open');
        expect(message.text).toContain('Credentials for &lt;acme.com&gt; in combolist (CRITICAL)');
        expect(message.text).toContain('Recon Monitor:');
        expect(buildDigestMessage({ ...busy, recon: null })).not.toBeNull();
    });
});
