import { generateWeeklyReport, DEFAULT_WINDOW_DAYS } from './generateWeeklyReport.js';
import { dependenciesWithLatest } from '../infrastructure/cache/repositoryStore.js';
import { repositoryLinks } from './exposure.js';
import { listIncidents } from '../infrastructure/breach/incidentStore.js';
import { list as listInvestigations } from '../infrastructure/darkweb/investigationStore.js';
import { listFindings } from '../infrastructure/recon/dorkFindingStore.js';
import { getSetting } from '../infrastructure/settings.js';

// Enough for any real week; the section's counts say how many were read.
const MONITOR_ROWS = 1000;

/**
 * Rows for the monitor sections — dark web, breach, recon — each null while its
 * monitor is off: a feature that is off gets no section, not "quiet".
 */
async function monitorRows({ windowDays = DEFAULT_WINDOW_DAYS, now } = {}) {
    const [breachOn, investigationsOn, reconOn] = await Promise.all([
        getSetting('breachMonitor.enabled'),
        getSetting('darkweb.investigationsEnabled'),
        getSetting('reconMonitor.enabled'),
    ]);

    const since = new Date((now ? new Date(now) : new Date()).getTime() - windowDays * 86_400_000);
    const [incidents, investigations, findings] = await Promise.all([
        breachOn ? listIncidents({ firstSeenSince: since, limit: MONITOR_ROWS }) : [],
        investigationsOn ? listInvestigations({ limit: 200 }) : [],
        reconOn ? listFindings({ firstObservedSince: since, limit: MONITOR_ROWS }) : [],
    ]);
    return {
        darkweb: breachOn || investigationsOn ? { incidents, investigations } : null,
        breach: breachOn ? { incidents } : null,
        recon: reconOn ? { findings } : null,
    };
}

/**
 * The digest, assembled.
 *
 * generateWeeklyReport() is pure — it takes rows and returns a shape, which is
 * what makes it testable without a database. This is the part that fetches
 * those rows, and it exists so the route, the weekly job and the email test do
 * not each assemble the report slightly differently and then disagree.
 *
 * @param {object} cache The vulnerability store
 * @param {{ repositoryIds?: number[], windowDays?: number, now?: Date|string }} [options]
 * @returns {Promise<object|null>}
 */
export async function buildReport(cache, options = {}) {
    const [vulnerabilities, links, dependencies, monitors] = await Promise.all([
        cache.getAll(),
        repositoryLinks(),
        dependenciesWithLatest(),
        options.repositoryIds ? null : monitorRows(options),
    ]);

    return generateWeeklyReport(vulnerabilities, { ...options, links, dependencies, ...(monitors ?? {}) });
}

export default buildReport;
