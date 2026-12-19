/**
 * The weekly digest's Breach Monitor and Recon Monitor sections: what first
 * appeared in the window, worst first, with how many are still open. Dark-web
 * incidents stay in their own section. Absent while a monitor is off, and in a
 * per-repository digest.
 */
import { test, expect, describe } from '@jest/globals';
import { generateWeeklyReport } from '#app/application/generateWeeklyReport.js';

const NOW = '2026-12-17T12:00:00Z';
const inside = '2026-12-15T09:00:00Z';
const later = '2026-12-16T09:00:00Z';
const outside = '2026-11-01T09:00:00Z';

const incident = (id, fingerprint, severity, status, firstSeenAt) => ({
    id, fingerprint, title: `incident ${id}`, severity, status, sourceName: 'leakcheck', firstSeenAt,
    evidence: { assetValue: 'j@acme.com' },
});
const finding = (id, severity, status, firstObservedAt) => ({
    id, url: `https://acme.com/${id}`, assetValue: 'acme.com', category: 'EXPOSED_FILES', severity, status, firstObservedAt,
});

describe('weekly report: breach section', () => {
    const report = generateWeeklyReport([], {
        now: NOW,
        breach: {
            incidents: [
                incident(1, '3:leakcheck', 'MEDIUM', 'OPEN', later),
                incident(2, '3:hibp', 'CRITICAL', 'RESOLVED', inside),
                incident(3, '3:darkweb:x.onion', 'HIGH', 'OPEN', inside),
                incident(4, '3:dehashed', 'HIGH', 'OPEN', outside),
            ],
        },
    });

    test('lists non-dark-web incidents new in the window, worst first, with the open count', () => {
        expect(report.breach.count).toBe(2);
        expect(report.breach.openCount).toBe(1);
        expect(report.breach.items.map(i => i.id)).toEqual([2, 1]);
        expect(report.breach.items[0]).toMatchObject({ assetValue: 'j@acme.com', source: 'leakcheck' });
        expect(report.breach.bySeverity).toMatchObject({ CRITICAL: 1, MEDIUM: 1, HIGH: 0 });
        expect(report.breach.summary).toBe('2 new breach incidents, 1 still open');
    });

    test('a breach incident alone is enough to send a report', () => {
        expect(report).not.toBeNull();
    });
});

describe('weekly report: recon section', () => {
    test('lists findings first observed in the window, worst first', () => {
        const report = generateWeeklyReport([], {
            now: NOW,
            recon: { findings: [finding(1, 'LOW', 'OPEN', inside), finding(2, 'HIGH', 'ACKNOWLEDGED', later), finding(3, 'HIGH', 'OPEN', outside)] },
        });
        expect(report.recon.count).toBe(2);
        expect(report.recon.openCount).toBe(2);
        expect(report.recon.items.map(f => f.id)).toEqual([2, 1]);
        expect(report.recon.summary).toBe('2 new recon findings, 2 still open');
    });

    test('a quiet week says so', () => {
        const vulns = [{ cve_id: 'CVE-2026-0001', status: 'OPEN', severity: 'HIGH', first_seen: inside }];
        const report = generateWeeklyReport(vulns, { now: NOW, recon: { findings: [] }, breach: { incidents: [] } });
        expect(report.recon).toMatchObject({ quiet: true, count: 0, summary: 'No new recon findings' });
        expect(report.breach).toMatchObject({ quiet: true, summary: 'No new breach incidents' });
    });
});

describe('weekly report: monitors off or scoped', () => {
    test('no data given means no section', () => {
        const vulns = [{ cve_id: 'CVE-2026-0001', status: 'OPEN', severity: 'HIGH', first_seen: inside }];
        const report = generateWeeklyReport(vulns, { now: NOW });
        expect(report.breach).toBeNull();
        expect(report.recon).toBeNull();
    });

    test('a per-repository digest leaves the monitors out', () => {
        const report = generateWeeklyReport([], {
            now: NOW,
            repositoryIds: [1],
            dependencies: [{ repository_id: 1, repository_name: 'r', name: 'x', declared: '1.0.0', latest: '2.0.0', ecosystem: 'NPM' }],
            recon: { findings: [finding(1, 'HIGH', 'OPEN', inside)] },
        });
        expect(report?.recon ?? null).toBeNull();
    });
});
