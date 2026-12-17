import { generateWeeklyReport, DEFAULT_WINDOW_DAYS } from './generateWeeklyReport.js';
import { dependenciesWithLatest } from '../infrastructure/cache/repositoryStore.js';
import { repositoryLinks } from './exposure.js';
import { listIncidents } from '../infrastructure/breach/incidentStore.js';
import { list as listInvestigations } from '../infrastructure/darkweb/investigationStore.js';
import { getSetting } from '../infrastructure/settings.js';

// Enough for any real week; the section's counts say how many were read.
const DARKWEB_ROWS = 1000;

/**
 * Dark-web rows for the digest, or null when neither the Breach Monitor nor
 * investigations are on: a feature that is off gets no section, not "quiet".
 */
async function darkwebRows({ windowDays = DEFAULT_WINDOW_DAYS, now } = {}) {
    const [breachOn, investigationsOn] = await Promise.all([
        getSetting('breachMonitor.enabled'),
        getSetting('darkweb.investigationsEnabled'),
    ]);
    if (!breachOn && !investigationsOn) return null;

    const since = new Date((now ? new Date(now) : new Date()).getTime() - windowDays * 86_400_000);
    const [incidents, investigations] = await Promise.all([
        breachOn ? listIncidents({ firstSeenSince: since, limit: DARKWEB_ROWS }) : [],
        investigationsOn ? listInvestigations({ limit: 200 }) : [],
    ]);
    return { incidents, investigations };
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
    const [vulnerabilities, links, dependencies, darkweb] = await Promise.all([
        cache.getAll(),
        repositoryLinks(),
        dependenciesWithLatest(),
        options.repositoryIds ? null : darkwebRows(options),
    ]);

    return generateWeeklyReport(vulnerabilities, { ...options, links, dependencies, darkweb });
}

export default buildReport;
