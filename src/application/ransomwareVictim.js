import { AssetKind } from '../domain/enums/AssetKind.js';

/**
 * A ransomware victim listing, from any tracker or leak site, in one shape.
 *
 * Pure: no database, no network. Trackers name the same fields differently
 * (ransomware.live: `victim`, `group`, `domain`, `url`; RansomLook: `name`,
 * `group`, `domain`, `link`), so normalising happens once here and every
 * ransomware source — the trackers, the RSS feeds, the leak sites themselves —
 * produces the same content item. That is what lets one listing seen on four
 * sources fold into one incident: the incident key depends on the group, never
 * on the source. It does not include the victim: trackers spell the same victim
 * differently and not all of them carry its website, while the incident is
 * already per monitored asset — so (asset, group) is the listing.
 *
 * @typedef {object} Victim
 * @property {string} group
 * @property {string} victim
 * @property {string|null} website
 * @property {string|null} postUrl
 * @property {string|null} discoveredAt
 */

const first = (raw, keys) => {
    for (const key of keys) {
        const value = raw[key];
        if (value !== undefined && value !== null && String(value).trim() !== '') return String(value).trim();
    }
    return null;
};

/**
 * @param {object} raw  A tracker record
 * @returns {Victim|null} null when the record names no victim or no group
 */
export function normalizeVictim(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const group = first(raw, ['group_name', 'group']);
    const victim = first(raw, ['post_title', 'victim', 'name', 'title']);
    if (!group || !victim) return null;
    return {
        group,
        victim,
        website: first(raw, ['website', 'domain']),
        postUrl: first(raw, ['post_url', 'url', 'link', 'claim_url']),
        discoveredAt: first(raw, ['discovered', 'attackdate', 'date', 'published']),
    };
}

/** The host of a website value, with any scheme, path and leading www. removed. */
function hostOf(website) {
    if (!website) return null;
    const text = String(website).trim().toLowerCase();
    let host;
    try {
        host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `http://${text}`).hostname;
    } catch {
        return null;
    }
    return host.replace(/^www\./, '') || null;
}

const collapse = text => String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** A group name as an identity: lower-cased, letters and digits only ("LockBit 3" → "lockbit3"). */
export function groupKey(group) {
    return String(group ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * The victim's identity within a group: its website's host when there is one,
 * otherwise its name, lower-cased with whitespace collapsed.
 * @param {{ victim: string, website?: string|null }} v
 * @returns {string}
 */
export function victimKey(v) {
    return hostOf(v.website) ?? collapse(v.victim);
}

const isHostOrSubdomain = (host, domain) => host === domain || host.endsWith(`.${domain}`);

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Does a listing name this asset? Domains compare by host (the domain or a
 * subdomain of it, never a look-alike); keywords match whole words of the victim
 * name. Other kinds never match a listing: a listing names a company, not a
 * person or a credential.
 *
 * @param {Victim} v
 * @param {{ kind: string, value: string }} asset
 * @returns {boolean}
 */
export function victimMatchesAsset(v, asset) {
    const value = collapse(asset?.value);
    if (!value) return false;
    if (asset.kind === AssetKind.DOMAIN) {
        const host = hostOf(v.website);
        if (host && isHostOrSubdomain(host, value)) return true;
        const named = hostOf(v.victim);
        return Boolean(named && named.includes('.') && isHostOrSubdomain(named, value));
    }
    if (asset.kind === AssetKind.KEYWORD) {
        return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(value)}(?![\\p{L}\\p{N}])`, 'iu').test(collapse(v.victim));
    }
    return false;
}

/**
 * The content item a listing becomes. Its text carries the victim name and
 * website so the shared matcher finds the asset in it; its incident key folds
 * the same listing from every source into one incident.
 *
 * @param {Victim} v
 * @param {string} sourceName
 * @returns {import('./breachExposure.js').ContentItem}
 */
export function victimToContentItem(v, sourceName) {
    const text = [v.victim, v.website].filter(Boolean).join(' ');
    return {
        text: `${text} listed by ${v.group}`,
        ref: v.postUrl ?? null,
        recordCount: 1,
        reason: `Listed on the ${v.group} ransomware leak site (seen via ${sourceName})`,
        signal: 'ransomware_listing',
        incidentKey: `ransomware:${groupKey(v.group)}`,
        incidentTitle: `Ransomware listing of ${v.victim} by ${v.group}`,
        // Lets a resolved listing reopen when the group posts the asset again.
        discoveredAt: v.discoveredAt ?? null,
    };
}
