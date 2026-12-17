import { torConfigured } from '../../tor/torHttp.js';
import { searchOnion, ahmiaClearwebSearch } from '../../darkweb/searchOnion.js';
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
 * Without Tor it falls back to Ahmia's clearweb front end, and says so.
 */

const NAME = 'darkwebsearch';
const KIND = 'search';
const FALLBACK_ENGINE = 'ahmia';
const DEFAULT_MAX = 20;

export async function unconfiguredReason() {
    return null;
}

/** Shown beside the source: how it is searching right now. */
export async function statusNote() {
    return torConfigured() ? null : 'Ahmia clearweb fallback (Tor not configured)';
}

function maxQueries() {
    const n = Number.parseInt(process.env.DARKWEB_SEARCH_MAX_QUERIES ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX;
}

function searchedAssets(assets) {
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

function toItem(asset, result) {
    const host = hostOf(result.url);
    const label = result.hostLabel ? ` (catalogued as ${result.hostLabel.replace(/_/g, ' ')})` : '';
    return {
        text: result.title,
        ref: result.url,
        recordCount: 1,
        reason: `Named in a dark-web search result on ${host}${label}, found through ${result.engine}`,
        signal: 'darkweb_mention',
        incidentKey: `darkweb:${host}`,
        incidentTitle: `Mention of ${asset.value} on ${host}`,
    };
}

function matches(asset, result) {
    return evaluateAssetMatch(asset, `${result.title}\n${result.url}`).verdict === 'match';
}

/**
 * @param {Array<object>} assets
 * @param {{ search?: Function, fallback?: Function }} [deps]
 */
export async function fetch(assets = [], { search = searchOnion, fallback = ahmiaClearwebSearch } = {}) {
    const watched = searchedAssets(assets);
    if (watched.length === 0) return [];

    const viaTor = torConfigured();
    const engines = viaTor ? activeEngines(await listEntries({ category: 'search_engines' })).queryable : [];
    const units = viaTor
        ? watched.flatMap(asset => engines.map(engine => ({ key: `${asset.id}:${engine.host}`, asset, engine })))
        : watched.map(asset => ({ key: `${asset.id}:${FALLBACK_ENGINE}`, asset, engine: null }));

    const picked = pickUnits(units, await loadCursor(KIND), maxQueries());
    const byAsset = new Map();
    for (const unit of picked) {
        const group = byAsset.get(unit.asset.id) ?? { asset: unit.asset, engines: [], keys: [] };
        if (unit.engine) group.engines.push(unit.engine);
        group.keys.push(unit.key);
        byAsset.set(unit.asset.id, group);
    }

    const items = [];
    for (const { asset, engines: used, keys } of byAsset.values()) {
        try {
            const { results } = viaTor ? await search(asset.value, { engines: used }) : await fallback(asset.value);
            for (const result of results) if (matches(asset, result)) items.push(toItem(asset, result));
        } catch (err) {
            logger.warn({ err: err.message, source: NAME, assetId: asset.id }, 'Dark-web search failed for an asset');
        }
        await stampUnits(KIND, keys);
    }
    return items;
}
