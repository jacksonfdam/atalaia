/**
 * The digest renderers draw the dark-web section: its summary line and its
 * rows, escaped and never as links, "No dark-web activity" in a quiet week,
 * and nothing at all when the report has no section.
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
    openTotal: 0,
    openBySeverity: {},
};
const busy = {
    ...base,
    darkweb: {
        quiet: false,
        summary: '1 ransomware leak-site listing, 0 dark-web mentions, 0 investigations',
        listings: { count: 1, items: [{ id: 1, title: 'acme.com listed by <LockBit> on abc.onion', severity: 'CRITICAL', status: 'OPEN', source: 'ransomwarelive' }] },
        mentions: { count: 0, items: [] },
        investigations: { count: 0, items: [] },
    },
};
const quiet = { ...base, openTotal: 1, darkweb: { quiet: true, summary: 'No dark-web activity', listings: { count: 0, items: [] }, mentions: { count: 0, items: [] }, investigations: { count: 0, items: [] } } };

describe('dark-web section in the digests', () => {
    test.each([['professional', formatReportHtmlProfessional], ['minimal', formatReportHtmlMinimal]])('%s email: summary and escaped rows, no links', (_name, render) => {
        const html = render(busy);
        expect(html).toContain('Dark web');
        expect(html).toContain('1 ransomware leak-site listing');
        expect(html).toContain('acme.com listed by &lt;LockBit&gt; on abc.onion');
        expect(html).not.toMatch(/href="[^"]*onion/);
        expect(render(quiet)).toContain('No dark-web activity');
        expect(render({ ...base, openTotal: 1, darkweb: null })).not.toContain('Dark web');
    });

    test('telegram: summary and rows; a listing alone is enough to send', () => {
        const message = buildDigestMessage(busy);
        expect(message.text).toContain('Dark web');
        expect(message.text).toContain('acme.com listed by &lt;LockBit&gt; on abc.onion');
        expect(buildDigestMessage(quiet).text).toContain('No dark-web activity');
    });
});
