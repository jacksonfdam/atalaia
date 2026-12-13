/**
 * The manual-import source — the "you drive, one page at a time" path.
 *
 * It is pushed to, never fetched from: an operator navigates in their own
 * browser, to a forum thread, a paste, a dump they already have access to, and
 * submits that page's text (or HTML) here. Atalaia normalizes it into content
 * items the matcher runs over. There is no crawler, no stored forum credential,
 * no autonomous collection — those are deliberately out of scope.
 */

/** Always available: it needs no key. */
export function unconfiguredReason() {
    return null;
}

/** Push-only: there is nothing to fetch autonomously. */
export async function fetch() {
    return [];
}

/** Strip tags and collapse whitespace from pasted HTML into readable text. */
function htmlToText(html) {
    return String(html)
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<\/?(?:br|p|div|tr|li|h[1-6])\b[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/[ \t]+/g, ' ');
}

/**
 * Normalize an operator-submitted page/dump into content items for the matcher.
 *
 * @param {{ sourceUrl?: string, content?: string, html?: string }} payload
 * @returns {Array<{ text: string, ref: string|null, recordCount: number }>}
 */
export function ingest(payload = {}) {
    const text = payload.html ? htmlToText(payload.html) : String(payload.content ?? '');
    if (!text.trim()) return [];

    const recordCount = text.split(/\r?\n/).filter(line => line.trim()).length;
    return [{ text, ref: payload.sourceUrl ?? null, recordCount }];
}
