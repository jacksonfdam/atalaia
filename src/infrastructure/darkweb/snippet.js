/**
 * Short excerpts of dark-web text, made safe to store and show.
 *
 * What a search engine prints beside a result, or what a previewed page says,
 * can carry other people's credentials. Before an excerpt is kept or shown,
 * password values, email local parts and hash- or key-like tokens are masked,
 * whitespace is collapsed and the text is cut to a fixed length. Onion host
 * names are left readable: they are addresses, not secrets.
 */

export const SNIPPET_MAX = 300;

const MARK = '••••';
const PASSWORD = /\b(pass(?:word)?|pwd)(\s*[:=]\s*)\S+/gi;
const EMAIL = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9])[A-Za-z0-9._%+-]*@(?=[A-Za-z0-9-]+\.)/g;
const HEX = /\b[0-9a-f]{32,}\b/gi;
const KEYLIKE = /(?<![A-Za-z0-9+/=_-])(?=[A-Za-z0-9+/=_-]*\d)[A-Za-z0-9+/=_-]{24,}/g;

function maskToken(match, offset, text) {
    if (text.startsWith('.onion', offset + match.length)) return match;
    return `${match.slice(0, 2)}${MARK}`;
}

/**
 * @param {string} text
 * @param {number} [max]  The longest result, ellipsis included
 * @returns {string}
 */
export function maskSnippet(text, max = SNIPPET_MAX) {
    const masked = String(text ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(PASSWORD, (_, key, sep) => `${key}${sep}${MARK}`)
        .replace(EMAIL, '$1•••@')
        .replace(HEX, maskToken)
        .replace(KEYLIKE, maskToken);
    return masked.length > max ? `${masked.slice(0, max - 1).trimEnd()}…` : masked;
}
