import { FEED_TIMEOUT_MS, USER_AGENT, withRetry } from '../../feeds/feedUtils.js';

/**
 * Shared HTTP plumbing for the search-provider connectors, mirroring the breach
 * vendorClient: a timeout, one retry, a stable User-Agent. Each provider differs
 * in auth and endpoint but maps its response onto the common
 * { url, title, snippet } result the evaluator consumes.
 *
 * @param {string} label provider name, for logs
 * @param {string} url
 * @param {{ headers?: Record<string,string>, timeoutMs?: number }} [options]
 * @returns {Promise<any>}
 */
export async function requestJson(label, url, { headers = {}, timeoutMs = FEED_TIMEOUT_MS } = {}) {
    return withRetry(label, async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await globalThis.fetch(url, {
                headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers },
                signal: controller.signal,
            });
            if (!response.ok) throw new Error(`${label} responded ${response.status}`);
            return await response.json();
        } finally {
            clearTimeout(timer);
        }
    });
}
