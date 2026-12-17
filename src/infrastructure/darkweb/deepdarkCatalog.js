/**
 * deepdarkCTI as a runtime source catalog.
 *
 * fastfire/deepdarkCTI (GPL-3.0) publishes Markdown tables of dark-web CTI
 * resources — search engines, ransomware leak sites and trackers, forums,
 * markets, Telegram channels, defacement archives, a most-exploited CVE list —
 * each with an ONLINE/OFFLINE status. Atalaia reads those files at runtime from
 * GitHub and keeps the parsed rows in Postgres. Nothing from them is committed
 * to this repository or bundled into an image: Atalaia is MIT, and using the
 * lists is not redistributing them.
 *
 * CATALOG_CATEGORIES is the one list of files read. Its `use` says what Atalaia
 * does with each category; 'catalog' means listed and used to label hosts only.
 */

export const CATALOG_SOURCE = 'https://github.com/fastfire/deepdarkCTI';
export const CATALOG_RAW_BASE = 'https://raw.githubusercontent.com/fastfire/deepdarkCTI/main';

const category = (name, use, extra = {}) => ({ category: name, file: `${name}.md`, use, ...extra });

export const CATALOG_CATEGORIES = Object.freeze([
    category('search_engines', 'onion search engines queried by dark-web search'),
    category('ransomware_gang', 'leak sites read over Tor, RSS feeds followed'),
    category('defacement', 'defacement archives searched by recon dorks'),
    category('cve_most_exploited', 'public exploit references on vulnerabilities', { nameColumn: 'cve' }),
    category('forum', 'catalog'),
    category('markets', 'catalog'),
    category('exploits', 'catalog'),
    category('phishing', 'catalog'),
    category('maas', 'catalog'),
    category('rat', 'catalog'),
    category('malware_samples', 'catalog'),
    category('others', 'catalog'),
    category('commercial_services', 'catalog'),
    category('counterfeit_goods', 'catalog'),
    category('discord', 'catalog'),
    category('methods', 'catalog'),
    category('telegram_infostealer', 'catalog'),
    category('telegram_threat_actors', 'catalog'),
    category('twitter', 'catalog'),
    category('twitter_threat_actors', 'catalog'),
]);

const STATUSES = new Set(['ONLINE', 'OFFLINE']);
// A Markdown link, tolerant of what the real lists contain: brackets inside the
// text, a space before the address, a missing closing parenthesis.
const MD_LINK = /\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s*([^)\s|]+)\)?/;
const BARE_URL = /https?:\/\/[^\s|)<>"']+/i;
const SEPARATOR = /^\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

/** A header cell as a key: "RSS Feed" → "rss_feed", "User:Password" → "user_password". */
function keyOf(header) {
    return header.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function cellsOf(line) {
    let text = line.trim();
    if (text.startsWith('|')) text = text.slice(1);
    if (text.endsWith('|')) text = text.slice(0, -1);
    return text.split('|').map(c => c.trim());
}

/**
 * An address as the lists write it, made usable: defanged dots restored
 * (`[.]onion`), a missing scheme added. Null when it still is not a URL.
 */
function normalizeUrl(raw) {
    let url = String(raw ?? '').trim().replace(/\[\.\]/g, '.');
    if (!url) return null;
    if (!/^https?:\/\//i.test(url)) {
        if (!/^[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(url)) return null;
        url = `http://${url}`;
    }
    try {
        return new URL(url).toString().replace(/\/$/, url.endsWith('/') ? '/' : '');
    } catch {
        return null;
    }
}

function plain(cell) {
    const link = cell.match(MD_LINK);
    return (link ? link[1] : cell).trim();
}

function hostOf(url) {
    try {
        return new URL(url).hostname.toLowerCase();
    } catch {
        return null;
    }
}

/**
 * @typedef {object} CatalogEntry
 * @property {string} category
 * @property {string} name
 * @property {string} url
 * @property {string|null} host
 * @property {boolean} isOnion
 * @property {'ONLINE'|'OFFLINE'|'UNKNOWN'} status
 * @property {string|null} rssUrl
 * @property {Record<string,string>} extra
 */

/**
 * Parse one category file. Tolerant by design: anything that is not a row of
 * the file's table, and any row with no address, is skipped; nothing throws.
 *
 * @param {string} categoryName
 * @param {string} markdown
 * @returns {CatalogEntry[]}
 */
export function parseCategory(categoryName, markdown) {
    const spec = CATALOG_CATEGORIES.find(c => c.category === categoryName) ?? { category: categoryName };
    const lines = String(markdown ?? '').split(/\r?\n/);
    const entries = [];
    let headers = null;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // A table ends at a line with no cell separator at all. A row that only
        // lost its leading pipe (it happens in the real lists) still belongs.
        if (!line.includes('|')) {
            headers = null;
            continue;
        }
        if (!headers) {
            if (SEPARATOR.test(lines[i + 1] ?? '')) {
                headers = cellsOf(line).map(keyOf);
                i++;
            }
            continue;
        }
        if (SEPARATOR.test(line)) continue;

        const cells = cellsOf(line);
        const row = Object.fromEntries(headers.map((h, idx) => [h, cells[idx] ?? '']));
        const entry = toEntry(spec, headers, row);
        if (entry) entries.push(entry);
    }
    return entries;
}

function toEntry(spec, headers, row) {
    const linkCell = headers.map(h => row[h]).find(c => MD_LINK.test(c));
    const link = linkCell?.match(MD_LINK);
    const bare = link ? null : headers.map(h => row[h]).map(c => c.match(BARE_URL)?.[0]).find(Boolean);
    const url = normalizeUrl(link?.[2] ?? bare);
    if (!url) return null;

    const nameKey = [spec.nameColumn, 'name', 'threat_actor_name'].find(k => k && row[k] && plain(row[k]));
    const name = nameKey
        ? plain(row[nameKey])
        : (link?.[1]?.trim() || plain(row.description ?? '') || hostOf(url) || url);

    const rawStatus = String(row.status ?? '').toUpperCase().trim();
    const status = STATUSES.has(rawStatus) ? rawStatus : 'UNKNOWN';
    const rss = row.rss_feed?.match(BARE_URL)?.[0] ?? null;

    const extra = {};
    for (const h of headers) {
        if (h === 'name' || h === 'status' || !h) continue;
        const value = plain(row[h] ?? '');
        if (value) extra[h] = value;
    }

    const host = hostOf(url);
    return {
        category: spec.category,
        name,
        url,
        host,
        isOnion: Boolean(host?.endsWith('.onion')),
        status,
        rssUrl: rss,
        extra,
    };
}
