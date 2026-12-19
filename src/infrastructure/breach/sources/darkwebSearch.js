import { torConfigured } from '../../tor/torHttp.js';
import { searchOnion } from '../../darkweb/searchOnion.js';
import { activeEngines } from '../../darkweb/onionSearchEngines.js';
import { listEntries, loadCursor, stampUnits } from '../../darkweb/catalogStore.js';
import { evaluateAssetMatch } from '../../../application/assetMatch.js';
import { AssetKind, RECON_TERM_KINDS } from '../../../domain/enums/AssetKind.js';
import logger from '../../logger.js';

/**
 * Dark-web search: watched assets looked up on onion search engines.
 *
 * Every DOMAIN asset (owned or third-party) and every KEYWORD, EMAIL or
 * USERNAME asset the operator opted into recon is searched. A run makes at most
 * DARKWEB_SEARCH_MAX_QUERIES (asset × engine) queries, least recently run
 * first, so a few runs reach every pair without one run hammering the engines.
 *
 * A result counts only when its title or address names the asset. No result
 * page is ever opened here: monitoring reads search results, not the sites
 * they point at. One incident per asset and onion host.
 *
 * It needs Tor. Ahmia's clearweb front end no longer answers automated
 * searches, so a fallback would only send the watched names off-box to fail.
 */

const NAME = 'darkwebsearch';
const KIND = 'search';
const DEFAULT_MAX = 20;
// Shares the collection job's 900 s with the other sources.
const BUDGET_MS = 300_000;

export async function unconfiguredReason() {
    return torConfigured() ? null : 'Requires Tor: set TOR_SOCKS_URL, or start Atalaia with ./scripts/atalaia.sh up --tor.';
}

function maxQueries() {
    const n = Number.parseInt(process.env.DARKWEB_SEARCH_MAX_QUERIES ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX;
}

/** The assets a dark-web search looks for; also what an investigation's results are matched against. */
export function searchedAssets(assets) {
    return assets.filter(a => a.kind === AssetKind.DOMAIN || (RECON_TERM_KINDS.includes(a.kind) && a.reconEnabled === true));
}

const hostOf = url => {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
};

/** Least recently run first; never-run units before any that ran. */
function pickUnits(units, cursor, max) {
    return [...units]
        .sort((a, b) => (cursor.get(a.key)?.getTime() ?? -1) - (cursor.get(b.key)?.getTime() ?? -1))
        .slice(0, max);
}

/** One search result naming an asset, as a breach content item. */
export function mentionItem(asset, result) {
    const host = hostOf(result.url);
    const label = result.hostLabel ? ` (catalogued as ${result.hostLabel.replace(/_/g, ' ')})` : '';
    return {
        // Title and address: the exposure check matches this text again, and a
        // name that is only in the address must survive it.
        text: `${result.title}\n${result.url}`,
        ref: result.url,
        recordCount: 1,
        reason: `Named in a dark-web search result on ${host}${label}, found through ${result.engine}`,
        signal: 'darkweb_mention',
        incidentKey: `darkweb:${host}`,
        incidentTitle: `Mention of ${asset.value} on ${host}`,
    };
}

/** A result counts only when its title or address names the asset. */
export function matchesResult(asset, result) {
    return evaluateAssetMatch(asset, `${result.title}\n${result.url}`).verdict === 'match';
}

/**
 * @param {Array<object>} assets
 * @param {{ search?: Function, now?: () => number, budgetMs?: number }} [deps]
 */
export async function fetch(assets = [], { search = searchOnion, now = Date.now, budgetMs = BUDGET_MS } = {}) {
    if (!torConfigured()) return [];
    const watched = searchedAssets(assets);
    if (watched.length === 0) return [];

    const engines = activeEngines(await listEntries({ category: 'search_engines' })).queryable;
    const units = watched.flatMap(asset => engines.map(engine => ({ key: `${asset.id}:${engine.host}`, asset, engine })));

    const picked = pickUnits(units, await loadCursor(KIND), maxQueries());
    const byAsset = new Map();
    for (const unit of picked) {
        const group = byAsset.get(unit.asset.id) ?? { asset: unit.asset, engines: [], keys: [] };
        group.engines.push(unit.engine);
        group.keys.push(unit.key);
        byAsset.set(unit.asset.id, group);
    }

    const started = now();
    const items = [];
    let searched = 0;
    let failed = 0;
    let lastError = null;
    for (const { asset, engines: used, keys } of byAsset.values()) {
        if (now() - started >= budgetMs) break;
        try {
            const { results } = await search(asset.value, { engines: used });
            for (const result of results) if (matchesResult(asset, result)) items.push(mentionItem(asset, result));
            searched += 1;
            // Only a search that ran counts: a failed one goes first next run.
            await stampUnits(KIND, keys);
        } catch (err) {
            failed += 1;
            lastError = err;
            logger.warn({ err: err.message, source: NAME, assetId: asset.id }, 'Dark-web search failed for an asset');
        }
    }
    if (failed > 0 && searched === 0) {
        throw new Error(`No asset could be searched: ${lastError?.message ?? 'unknown error'}`);
    }
    return items;
}
