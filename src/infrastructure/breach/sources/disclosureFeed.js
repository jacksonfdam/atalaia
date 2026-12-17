import { FEED_TIMEOUT_MS } from '../../feeds/feedUtils.js';
import logger from '../../logger.js';

/**
 * Public breach disclosures — what the world has just learned was breached.
 *
 * Reads Have I Been Pwned's public breach list (`GET /api/v3/breaches`), which
 * needs no key and no account and carries nothing about you: the request has no
 * query, so there is nothing of yours to leak. It is the vendor side of the
 * monitor: the other sources ask "has my data leaked?", this one asks "was a
 * service I depend on breached?".
 *
 * It returns every disclosure added in the last WINDOW_DAYS as an item whose text
 * names the service and its domain, so a monitored DOMAIN or KEYWORD asset
 * matches it the usual way. It also lists, per item, `candidates` — the names the
 * service goes by — and leaves deciding which of them is in the operator's stack
 * to the application layer, which owns the stack profile (collectBreachData).
 *
 * Fabricated lists and spam lists are skipped: they are not breaches.
 */

const NAME = 'disclosurefeed';
const URL_DEFAULT = 'https://haveibeenpwned.com/api/v3/breaches';
const WINDOW_DAYS = 90;
const MIN_CANDIDATE = 4;
const GENERIC_LABELS = new Set(['www', 'mail', 'app', 'apps', 'web', 'online', 'login', 'forum', 'forums', 'cloud', 'shop', 'store']);

/** Always collectable: no key to be missing. Off by default through the registry. */
export function unconfiguredReason() {
    return null;
}

/**
 * The lower-case names a breached service is known by: its name and title with
 * punctuation removed, and the labels of its domain (`trello` from `trello.com`,
 * both `app` and `acme` from `app.acme.io`, minus generic ones). Too-short names
 * are dropped, since a short word is as likely to be something else.
 *
 * @param {{ Name?: string, Title?: string, Domain?: string }} breach
 * @returns {string[]}
 */
export function candidateNames(breach) {
    const names = new Set();
    for (const raw of [breach?.Name, breach?.Title]) {
        const name = String(raw ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
        if (name) names.add(name);
    }
    const labels = String(breach?.Domain ?? '').toLowerCase().split('.').filter(Boolean);
    for (const label of labels.slice(0, -1)) if (!GENERIC_LABELS.has(label)) names.add(label);
    return [...names].filter(n => n.length >= MIN_CANDIDATE);
}

function describe(breach) {
    const classes = Array.isArray(breach.DataClasses) ? breach.DataClasses.join(', ') : '';
    const domain = breach.Domain ? ` (${breach.Domain})` : '';
    return (
        `${breach.Title || breach.Name}${domain} — breached ${breach.BreachDate ?? 'unknown date'}, ` +
        `disclosed ${String(breach.AddedDate ?? '').slice(0, 10) || 'unknown date'}; ` +
        `${Number(breach.PwnCount) || 0} accounts${classes ? `; exposed: ${classes}` : ''}`
    );
}

/**
 * @returns {Promise<Array<{ text: string, ref: string, recordCount: number, candidates: string[] }>>}
 */
export async function fetch() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
    let list;
    try {
        const response = await globalThis.fetch(URL_DEFAULT, {
            headers: { 'User-Agent': 'Atalaia', Accept: 'application/json' },
            signal: controller.signal,
        });
        if (!response.ok) throw new Error(`${NAME} responded ${response.status}`);
        list = await response.json();
    } finally {
        clearTimeout(timer);
    }
    if (!Array.isArray(list)) {
        logger.warn({ source: NAME }, 'Breach list was not an array');
        return [];
    }

    const since = Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000;
    return list
        .filter(b => b && !b.IsFabricated && !b.IsSpamList && Date.parse(b.AddedDate) >= since)
        .map(b => ({
            text: describe(b),
            ref: `https://haveibeenpwned.com/PwnedWebsites#${encodeURIComponent(b.Name)}`,
            recordCount: Number(b.PwnCount) || 1,
            candidates: candidateNames(b),
        }));
}
