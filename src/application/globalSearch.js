import { getSetting } from '../infrastructure/settings.js';
import { searchAssets } from '../infrastructure/breach/monitoredAssetStore.js';
import { searchIncidents } from '../infrastructure/breach/incidentStore.js';
import { searchFindings } from '../infrastructure/recon/dorkFindingStore.js';
import { search as searchInvestigations } from '../infrastructure/darkweb/investigationStore.js';
import { incidentKindOf } from '../domain/enums/IncidentKind.js';

/**
 * The console's one search box: a domain, an email, an IP or a credential hint,
 * looked up across monitored assets, breach and dark-web incidents, recon
 * findings and dark-web investigations at once.
 *
 * Only what the console already shows is searched — names, URLs, masked hints,
 * queries. Encrypted evidence is never decrypted to be searched, so a full
 * password finds nothing, by design. Each section is searched only while its
 * monitor is on, and the answer says which were, so "no results" is never
 * claimed for a section that was not looked at.
 */

export const SEARCH_MIN = 2;
export const SEARCH_MAX = 200;
export const SECTION_LIMIT_MAX = 50;

const defaults = {
    getSetting,
    searchAssets,
    searchIncidents,
    searchFindings,
    searchInvestigations,
};

/**
 * @param {string} term - already trimmed, SEARCH_MIN..SEARCH_MAX characters
 * @param {{ assetId?: number|null, limit?: number }} [options]
 * @param {Partial<typeof defaults>} [deps]
 */
export async function globalSearch(term, { assetId = null, limit = 10 } = {}, deps = {}) {
    const d = { ...defaults, ...deps };
    const [breach, recon, investigations] = await Promise.all([
        d.getSetting('breachMonitor.enabled'),
        d.getSetting('reconMonitor.enabled'),
        d.getSetting('darkweb.investigationsEnabled'),
    ]);

    const searched = [];
    const results = {};
    const tasks = [];
    const section = (name, run) => {
        searched.push(name);
        tasks.push(run().then(rows => { results[name] = rows; }));
    };

    if (breach || recon) section('assets', () => d.searchAssets(term, { limit }).then(rows => rows.map(presentAsset)));
    if (breach) section('incidents', () => d.searchIncidents(term, { assetId, limit }).then(rows => rows.map(presentIncident)));
    if (recon) section('reconFindings', () => d.searchFindings(term, { assetId, limit }).then(rows => rows.map(presentFinding)));
    // Investigations are not tied to an asset, so a scoped search leaves them out
    // rather than show runs that may be about something else.
    if (investigations && assetId === null) {
        section('investigations', () => d.searchInvestigations(term, { limit }).then(rows => rows.map(presentInvestigation)));
    }

    await Promise.all(tasks);
    return { query: term, assetId, searched, results };
}

function presentAsset(asset) {
    return { id: asset.id, kind: asset.kind, value: asset.value, label: asset.label ?? null, ownership: asset.ownership };
}

function presentIncident(incident) {
    return {
        id: incident.id,
        title: incident.title,
        kind: incidentKindOf(incident.fingerprint),
        severity: incident.severity,
        status: incident.status,
        assetId: incident.assetId,
        assetValue: incident.evidence?.assetValue ?? null,
        evidenceHint: incident.evidence?.evidenceHint ?? null,
        sourceName: incident.sourceName,
        lastSeenAt: incident.lastSeenAt,
    };
}

function presentFinding(finding) {
    return {
        id: finding.id,
        url: finding.url,
        title: finding.title ?? null,
        assetId: finding.assetId,
        assetValue: finding.assetValue,
        category: finding.category,
        severity: finding.severity,
        status: finding.status,
        evidenceHint: finding.evidenceHint ?? null,
        observedAt: finding.observedAt,
    };
}

function presentInvestigation(row) {
    return {
        id: row.id,
        query: row.query,
        preset: row.preset,
        status: row.status,
        resultCount: row.result_count ?? 0,
        createdAt: row.created_at,
    };
}
