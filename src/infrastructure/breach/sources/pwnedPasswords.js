import { FEED_TIMEOUT_MS, withRetry } from '../../feeds/feedUtils.js';
import logger from '../../logger.js';

/**
 * HIBP Pwned Passwords connector — free, no API key required.
 *
 * Uses the k-anonymity range API: only the first 5 hex characters of a SHA-1
 * (40 hex) or NTLM (32 hex) hash are ever sent over the network, with
 * `Add-Padding: true`. The remaining suffix is matched locally.
 */

const NAME = 'pwnedpasswords';
const BASE_URL = 'https://api.pwnedpasswords.com/range';
const USER_AGENT = 'Atalaia';
const SHA1_HEX = /^[0-9A-F]{40}$/;
const NTLM_HEX = /^[0-9A-F]{32}$/;

/** Always ready: Pwned Passwords requires no API key. */
export function unconfiguredReason() {
    return null;
}

function classifyHash(rawValue) {
    const normalized = String(rawValue ?? '').trim().toUpperCase();
    if (SHA1_HEX.test(normalized)) return { hash: normalized, mode: 'sha1' };
    if (NTLM_HEX.test(normalized)) return { hash: normalized, mode: 'ntlm' };
    return null;
}

function rangeUrl(prefix, mode) {
    return mode === 'ntlm' ? `${BASE_URL}/${prefix}?mode=ntlm` : `${BASE_URL}/${prefix}`;
}

async function fetchRange(url) {
    return withRetry(NAME, async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
        try {
            const response = await globalThis.fetch(url, {
                method: 'GET',
                headers: {
                    'Add-Padding': 'true',
                    'User-Agent': USER_AGENT,
                },
                signal: controller.signal,
            });
            if (response.status === 404) return '';
            if (!response.ok) throw new Error(`${NAME} responded ${response.status}`);
            return await response.text();
        } finally {
            clearTimeout(timer);
        }
    });
}

function parseRangeBody(body, suffix) {
    for (const line of String(body ?? '').split(/\r?\n/)) {
        const [rawSuffix, rawCount] = line.split(':');
        if (!rawSuffix || !rawCount) continue;
        if (rawSuffix.trim().toUpperCase() !== suffix) continue;

        const count = Number.parseInt(rawCount.trim(), 10);
        if (Number.isFinite(count) && count > 0) return count;
    }
    return 0;
}

/**
 * Query Pwned Passwords for HASH assets (40-hex SHA-1 or 32-hex NTLM).
 * Non-hash assets and unsupported hash lengths are ignored.
 *
 * @param {Array<{ kind: string, value: string }>} assets
 * @returns {Promise<Array<{ text: string, ref: string, recordCount: number, reason: string }>>}
 */
export async function fetch(assets = []) {
    const items = [];
    const rangeCache = new Map();

    for (const asset of assets) {
        if (asset?.kind !== 'HASH') continue;

        const parsed = classifyHash(asset.value);
        if (!parsed) continue;

        const { hash, mode } = parsed;
        const prefix = hash.slice(0, 5);
        const suffix = hash.slice(5);
        const url = rangeUrl(prefix, mode);

        let body;
        try {
            if (rangeCache.has(url)) {
                body = rangeCache.get(url);
            } else {
                body = await fetchRange(url);
                rangeCache.set(url, body);
            }
        } catch (err) {
            logger.warn({ err, source: NAME, mode, prefix }, 'Pwned Passwords query failed for a hash prefix');
            continue;
        }

        const count = parseRangeBody(body, suffix);
        if (count > 0) {
            const lower = hash.toLowerCase();
            items.push({
                text: `${lower}:${lower}`,
                ref: url,
                recordCount: count,
                reason: `Seen ${count} time${count === 1 ? '' : 's'} in Pwned Passwords (${mode.toUpperCase()})`,
            });
        }
    }

    return items;
}
