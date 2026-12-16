import { AssetKind, normalizeAssetKind } from '../domain/enums/AssetKind.js';

/**
 * Parse a pasted or uploaded list of monitored-asset values into
 * `{ kind, value }` entries, ready to hand to `createAsset` one by one.
 *
 * The input is a flat list: values separated by newlines, commas or
 * semicolons, so a one-per-line paste and a single CSV row both work. Blank
 * entries are dropped and case-insensitive duplicates within the batch are
 * collapsed (the store also dedupes against what is already stored).
 *
 * When `kind` is omitted or `AUTO`, each value's kind is detected from its
 * shape; otherwise every entry takes the one kind given.
 */

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;
const IPV6 = /^[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}$/i;

/**
 * Best-effort kind for a bare value, used when the caller asks to auto-detect.
 * Deliberately only distinguishes the shapes a paste can tell apart on its own
 * — email pattern, email, IP, domain. Usernames, keywords and hashes look like
 * plain words, so a caller that wants those passes an explicit kind instead.
 *
 * @param {string} value
 * @returns {string}
 */
export function detectKind(value) {
    const v = String(value ?? '').trim();
    if (v.startsWith('*@')) return AssetKind.EMAIL_PATTERN;
    if (v.includes('@')) return AssetKind.EMAIL;
    if (IPV4.test(v) || IPV6.test(v)) return AssetKind.IP_ADDRESS;
    return AssetKind.DOMAIN;
}

/**
 * @param {string} text
 * @param {string} [kind] - a specific AssetKind, or 'AUTO'/empty to detect
 * @returns {Array<{ kind: string, value: string }>}
 */
export function parseAssetList(text, kind = 'AUTO') {
    const explicit = kind && kind !== 'AUTO' ? normalizeAssetKind(kind) : null;
    const seen = new Set();
    const entries = [];

    for (const raw of String(text ?? '').split(/[\n,;]+/)) {
        const value = raw.trim();
        if (!value) continue;
        const key = value.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({ kind: explicit ?? detectKind(value), value });
    }

    return entries;
}
