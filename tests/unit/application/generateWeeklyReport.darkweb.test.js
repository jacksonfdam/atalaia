/**
 * The weekly digest's dark-web section: ransomware leak-site listings and
 * dark-web mentions of the operator's assets inside the window, plus the
 * investigations run in it. Present and saying so when quiet; absent only when
 * the caller has no dark-web data to give (monitor off, or a scoped digest).
 */
import { test, expect, describe } from '@jest/globals';
import { generateWeeklyReport } from '#app/application/generateWeeklyReport.js';

const NOW = '2026-12-17T12:00:00Z';
const inside = '2026-12-15T09:00:00Z';
const outside = '2026-11-01T09:00:00Z';

const incident = (fingerprint, firstSeenAt, title = fingerprint) => ({ id: fingerprint, fingerprint, title, severity: 'HIGH', status: 'OPEN', sourceName: 'ransomwarelive', firstSeenAt });
// One open CVE so the report exists at all.
const vulns = [{ cve_id: 'CVE-2026-0001', status: 'OPEN', severity: 'HIGH', first_seen: inside }];

describe('weekly report: dark web', () => {
    test('counts listings and mentions inside the window, and ignores older ones', () => {
        const report = generateWeeklyReport(vulns, {
            now: NOW,
            darkweb: {
                incidents: [
                    incident('3:ransomware:lockbit', inside, 'acme.com listed by LockBit'),
                    incident('4:ransomware:akira', inside, 'acme.io listed by Akira'),
                    incident('3:darkweb:forum.onion', inside, 'Mention of acme.com on forum.onion'),
                    incident('3:darkweb:old.onion', outside),
                    incident('3:ransomware:play', outside),
                    incident('3:hibp', inside),
                ],
                investigations: [
                    { id: 1, query: 'acme leak', status: 'ok', created_at: inside },
                    { id: 2, query: 'old', status: 'ok', created_at: outside },
                ],
            },
        });

        expect(report.darkweb.listings.count).toBe(2);
        expect(report.darkweb.mentions.count).toBe(1);
        expect(report.darkweb.listings.items.map(i => i.title)).toEqual(['acme.com listed by LockBit', 'acme.io listed by Akira']);
        expect(report.darkweb.investigations.count).toBe(1);
        expect(report.darkweb.quiet).toBe(false);
        expect(report.darkweb.summary).toBe('2 ransomware leak-site listings, 1 dark-web mention, 1 investigation');
    });

    test('a quiet week says so rather than leaving the section out', () => {
        const report = generateWeeklyReport(vulns, { now: NOW, darkweb: { incidents: [], investigations: [] } });
        expect(report.darkweb).toMatchObject({ quiet: true, summary: 'No dark-web activity', listings: { count: 0 }, mentions: { count: 0 } });
    });

    test('no dark-web data given: no section', () => {
        expect(generateWeeklyReport(vulns, { now: NOW }).darkweb).toBeNull();
    });

    test('a listing alone is enough to send a report', () => {
        const report = generateWeeklyReport([], { now: NOW, darkweb: { incidents: [incident('3:ransomware:lockbit', inside)], investigations: [] } });
        expect(report).not.toBeNull();
        expect(report.darkweb.listings.count).toBe(1);
    });
});
