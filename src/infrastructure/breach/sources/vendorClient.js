import { FEED_TIMEOUT_MS, USER_AGENT, withRetry } from '../../feeds/feedUtils.js';

/**
 * Shared HTTP plumbing for the licensed vendor connectors (SpyCloud, Recorded
 * Future, Flashpoint, Intel 471). Each vendor differs in auth and endpoints, but
 * they all: time out, retry once, send a stable User-Agent, and map their
 * credential records onto the same content-line shape the matcher consumes
 * (`email:password` / `email:hash`), so one matcher serves every source.
 */

/**
 * Request JSON with a timeout and one retry. Non-2xx throws so withRetry logs
 * it; a 404 (no records for this asset) is returned as null rather than thrown.
 *
 * @param {string} label  source name, for logs
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string,string>, body?: object }} [options]
 * @returns {Promise<any|null>}
 */
export async function requestJson(label, url, { method = 'GET', headers = {}, body = null } = {}) {
    return withRetry(label, async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
        try {
            const response = await globalThis.fetch(url, {
                method,
                headers: {
                    'User-Agent': USER_AGENT,
                    Accept: 'application/json',
                    ...(body ? { 'Content-Type': 'application/json' } : {}),
                    ...headers,
                },
                body: body ? JSON.stringify(body) : undefined,
                signal: controller.signal,
            });
            if (response.status === 404) return null;
            if (!response.ok) throw new Error(`${label} responded ${response.status}`);
            return await response.json();
        } finally {
            clearTimeout(timer);
        }
    });
}

/**
 * The credential value from a vendor record, whatever field it lands in. The
 * matcher classifies plaintext vs hash by the string's shape, so any of these
 * is fine to pass through.
 */
export function pickSecret(rec = {}) {
    return (
        rec.password ??
        rec.plaintext ??
        rec.plaintext_password ??
        rec.target_password ??
        rec.sha1 ??
        rec.sha256 ??
        rec.md5 ??
        rec.hash ??
        null
    );
}

/** The assets a credential vendor can be queried on: emails, patterns, domains. */
export function queryableAssets(assets) {
    return assets.filter(a => ['EMAIL', 'EMAIL_PATTERN', 'DOMAIN'].includes(a.kind));
}

/**
 * Turn one vendor credential record into a content item the matcher reads.
 * `email` plus an optional `secret` becomes a line the matcher recognises; the
 * breach title/date ride along as the reference and record count.
 *
 * @param {{ email?: string, username?: string, secret?: string, source?: string, ref?: string }} record
 * @returns {{ text: string, ref: string|null, recordCount: number }|null}
 */
export function recordToItem(record) {
    const subject = record.email || record.username;
    if (!subject) return null;
    const text = record.secret ? `${subject}:${record.secret}` : subject;
    return { text, ref: record.ref ?? record.source ?? null, recordCount: 1 };
}
