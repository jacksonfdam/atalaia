import { resolveSourceKey } from '../breachSourceConfig.js';
import { queryableAssets } from './vendorClient.js';
import { FEED_TIMEOUT_MS } from '../../feeds/feedUtils.js';
import logger from '../../logger.js';

/**
 * Have I Been Pwned (HIBP) v3 connector — individual API key, optional.
 *
 * Queries `/breachedaccount/{account}` for EMAIL assets and `/breacheddomain/{domain}`
 * for DOMAIN / EMAIL_PATTERN assets (if the configured key has domain access).
 * HIBP never returns passwords, so hits are mentions (MEDIUM severity, no bulk
 * or premium nudge). 404 is treated as clean (no hit), 429 honours Retry-After,
 * and missing keys degrade safely to [].
 */

const NAME = 'hibp';
const DEFAULT_BASE = 'https://haveibeenpwned.com/api/v3';
const USER_AGENT = 'Atalaia';
const DEFAULT_DELAY_MS = 1600;
const MAX_RETRY_AFTER_MS = 30000;

function sleep(ms) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise(resolve => setTimeout(resolve, ms));
}

function rateDelayMs() {
    const raw = process.env.HIBP_RATE_LIMIT_MS;
    if (raw === undefined) return DEFAULT_DELAY_MS;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_DELAY_MS;
}

function parseRetryAfterMs(headerValue) {
    if (!headerValue) return DEFAULT_DELAY_MS;
    const seconds = Number.parseFloat(headerValue);
    if (Number.isFinite(seconds) && seconds >= 0) {
        return Math.min(Math.ceil(seconds * 1000), MAX_RETRY_AFTER_MS);
    }
    return DEFAULT_DELAY_MS;
}

export async function unconfiguredReason() {
    const { apiKey } = await resolveSourceKey(NAME);
    return apiKey ? null : 'No HIBP API key configured';
}

async function hibpGet(url, apiKey) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
        try {
            const response = await globalThis.fetch(url, {
                method: 'GET',
                headers: {
                    'hibp-api-key': apiKey,
                    'User-Agent': USER_AGENT,
                    Accept: 'application/json',
                },
                signal: controller.signal,
            });

            if (response.status === 404) return { status: 404, data: null };
            if (response.status === 401 || response.status === 403) {
                return { status: response.status, data: null };
            }
            if (response.status === 429 && attempt === 0) {
                const waitMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
                logger.warn({ source: NAME, waitMs }, 'HIBP rate limited (429); waiting before retry');
                await sleep(waitMs);
                continue;
            }
            if (!response.ok) {
                throw new Error(`${NAME} responded ${response.status}`);
            }
            return { status: response.status, data: await response.json() };
        } finally {
            clearTimeout(timer);
        }
    }
    throw new Error(`${NAME} responded 429 after retry`);
}

function itemsFromBreaches(account, breaches) {
    if (!Array.isArray(breaches)) return [];
    const items = [];
    for (const breach of breaches) {
        const name = breach?.Name || breach?.Title;
        if (!name) continue;
        const label = breach.BreachDate ? `${name} (${breach.BreachDate})` : name;
        items.push({
            text: `${account} — ${label}`,
            ref: `https://haveibeenpwned.com/PwnedWebsites#${encodeURIComponent(name)}`,
            recordCount: 1,
        });
    }
    return items;
}

function itemsFromDomainResult(domain, data, url) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
    const items = [];
    for (const [alias, breaches] of Object.entries(data)) {
        const list = Array.isArray(breaches) ? breaches.filter(Boolean) : [];
        if (list.length === 0) continue;
        const account = `${alias}@${domain}`;
        items.push({
            text: `${account} — ${list.join(', ')}`,
            ref: url,
            recordCount: 1,
        });
    }
    return items;
}

/**
 * Query HIBP for EMAIL, EMAIL_PATTERN, and DOMAIN assets.
 * Returns [] when no API key is configured.
 *
 * @param {Array<{ kind: string, value: string }>} assets
 * @returns {Promise<Array<{ text: string, ref: string, recordCount: number }>>}
 */
export async function fetch(assets = []) {
    const { apiKey, baseUrl } = await resolveSourceKey(NAME);
    if (!apiKey) return [];

    const base = (baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
    const delayMs = rateDelayMs();
    const items = [];
    let domainAccessDenied = false;
    let madeRequest = false;

    for (const asset of queryableAssets(assets)) {
        const isEmail = asset.kind === 'EMAIL';
        if (!isEmail && domainAccessDenied) continue;

        if (madeRequest && delayMs > 0) {
            await sleep(delayMs);
        }
        madeRequest = true;

        try {
            if (isEmail) {
                const url = `${base}/breachedaccount/${encodeURIComponent(asset.value)}?truncateResponse=false`;
                const res = await hibpGet(url, apiKey);
                if (res.status === 401 || res.status === 403) {
                    logger.warn({ source: NAME, status: res.status }, 'HIBP rejected API key');
                    return items;
                }
                if (res.data) {
                    items.push(...itemsFromBreaches(asset.value, res.data));
                }
            } else {
                const domain = asset.value.replace(/^\*?@/, '');
                const url = `${base}/breacheddomain/${encodeURIComponent(domain)}`;
                const res = await hibpGet(url, apiKey);
                if (res.status === 401 || res.status === 403) {
                    domainAccessDenied = true;
                    logger.info(
                        { source: NAME, status: res.status, assetKind: asset.kind },
                        'HIBP API key does not include domain-search access; skipping domain assets'
                    );
                    continue;
                }
                if (res.data) {
                    items.push(...itemsFromDomainResult(domain, res.data, url));
                }
            }
        } catch (err) {
            logger.warn({ err, source: NAME, assetKind: asset.kind }, 'HIBP query failed for an asset');
        }
    }

    return items;
}
