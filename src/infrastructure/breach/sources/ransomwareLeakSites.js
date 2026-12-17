import { torConfigured, torFetchText } from '../../tor/torHttp.js';
import { listEntries, loadCursor, stampUnits } from '../../darkweb/catalogStore.js';
import { evaluateAssetMatch } from '../../../application/assetMatch.js';
import { victimToContentItem } from '../../../application/ransomwareVictim.js';
import { AssetKind } from '../../../domain/enums/AssetKind.js';
import logger from '../../logger.js';

/**
 * Ransomware leak sites, read over Tor.
 *
 * The dark-web catalog lists hundreds of ransomware group sites. Each run reads
 * the landing page of at most DARKWEB_LEAKSITE_MAX_PER_RUN of the ONLINE onion
 * ones, least recently read first, as text (no media, capped, never stored).
 * Only the landing address is requested: no pagination, no clicking into posts,
 * no downloads. A watched domain or opted-in keyword named on the page becomes
 * a ransomware listing by that group, the same incident the trackers raise.
 */

const NAME = 'ransomwareleaksites';
const KIND = 'leaksite';
const DEFAULT_MAX = 25;
const WINDOW = 60;
// The collection job expires at 900 s; Tor reads stop well before that and
// the sites left over go first next run.
const BUDGET_MS = 300_000;

export async function unconfiguredReason() {
    return torConfigured() ? null : 'Requires Tor: set TOR_SOCKS_URL, or start Atalaia with ./scripts/atalaia.sh up --tor.';
}

function maxPerRun() {
    const n = Number.parseInt(process.env.DARKWEB_LEAKSITE_MAX_PER_RUN ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX;
}

function watchedOf(assets) {
    return assets.filter(a => a.kind === AssetKind.DOMAIN || (a.kind === AssetKind.KEYWORD && a.reconEnabled === true));
}

/** The stretch of page text around a match, cut at word edges: the listing as the site wrote it. */
function listingAround(text, asset) {
    const at = text.toLowerCase().indexOf(String(asset.value).toLowerCase());
    if (at < 0) return null;
    let start = Math.max(0, at - WINDOW);
    let end = Math.min(text.length, at + asset.value.length + WINDOW);
    // Prefer the sentence or list entry the name is in.
    const before = text.slice(start, at).search(/[.|•·\n][^.|•·\n]*$/);
    if (before >= 0) start += before + 1;
    const after = text.slice(at).search(/[.|•·\n]/);
    if (after >= 0) end = Math.min(end, at + after);
    if (start > 0 && !/\s/.test(text[start - 1])) start = text.indexOf(' ', start) + 1 || start;
    return text.slice(start, end).trim();
}

/**
 * @param {Array<object>} assets
 * @param {{ fetchText?: Function }} [deps]
 */
export async function fetch(assets = [], { fetchText = torFetchText, now = Date.now, budgetMs = BUDGET_MS } = {}) {
    if (!torConfigured()) return [];
    const watched = watchedOf(assets);
    if (watched.length === 0) return [];

    const sites = await listEntries({ category: 'ransomware_gang', status: 'ONLINE', onion: true });
    const cursor = await loadCursor(KIND);
    const picked = [...sites]
        .sort((a, b) => (cursor.get(a.url)?.getTime() ?? -1) - (cursor.get(b.url)?.getTime() ?? -1))
        .slice(0, maxPerRun());

    const started = now();
    const items = [];
    let read = 0;
    let failed = 0;
    let lastError = null;
    for (const site of picked) {
        if (now() - started >= budgetMs) break;
        try {
            const { text } = await fetchText(site.url);
            for (const asset of watched) {
                if (evaluateAssetMatch(asset, text).verdict !== 'match') continue;
                const listing = listingAround(text, asset);
                if (!listing) continue;
                items.push(victimToContentItem({ group: site.name, victim: listing, website: null, postUrl: site.url, discoveredAt: null }, NAME));
            }
            read += 1;
            // Only a site that was read counts as read: a failed one goes
            // first again next run.
            await stampUnits(KIND, [site.url]);
        } catch (err) {
            failed += 1;
            lastError = err;
            logger.info({ err: err.message, source: NAME, group: site.name }, 'Leak site could not be read');
        }
    }
    // Every site failing (Tor down, say) is not "no listings".
    if (failed > 0 && read === 0) {
        throw new Error(`None of ${failed} leak sites could be read: ${lastError?.message ?? 'unknown error'}`);
    }
    return items;
}
