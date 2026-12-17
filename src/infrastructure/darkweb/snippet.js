/**
 * Short excerpts of dark-web text, made safe to store and show.
 *
 * What a search engine prints beside a result, or what a previewed page says,
 * can carry other people's credentials. Before an excerpt is kept or shown,
 * password and CVV values, the password half of a combolist line, card
 * numbers (Luhn-valid, last four kept), email local parts and hash- or
 * key-like tokens are masked, whitespace is collapsed and the text is cut to
 * a fixed length. Onion host names are left readable: they are addresses, not
 * secrets. Every pattern starts only at the start of a run, so hostile input
 * costs linear time.
 */

export const SNIPPET_MAX = 300;

const MARK = '••••';
const PASSWORD = /\b(pass(?:word|wd)?|pwd|pw)(\s*[:=]\s*|\s+is\s+)\S+/gi;
const CVV = /\b(cvv2?|cvc)(\s*[:=]?\s*)\d{3,4}\b/gi;
// email:password, email;password, email|password: the usual combolist line.
const COMBO = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})([:;|])\S+/g;
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;
const EMAIL = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9])[A-Za-z0-9._%+-]*@(?=[A-Za-z0-9-]+\.)/g;
const HEX = /\b[0-9a-f]{32,}\b/gi;
const KEYLIKE = /(?<![A-Za-z0-9+/=_-])(?=[A-Za-z0-9+/=_-]*\d)[A-Za-z0-9+/=_-]{24,}/g;

function luhn(digits) {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let d = Number(digits[digits.length - 1 - i]);
        if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
        sum += d;
    }
    return sum % 10 === 0;
}

function maskCard(match) {
    const digits = match.replace(/\D/g, '');
    return luhn(digits) ? `${MARK}${digits.slice(-4)}` : match;
}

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
        .replace(CVV, (_, key, sep) => `${key}${sep || ' '}${MARK}`)
        .replace(COMBO, (_, email, sep) => `${email}${sep}${MARK}`)
        .replace(EMAIL, '$1•••@')
        .replace(CARD, maskCard)
        .replace(HEX, maskToken)
        .replace(KEYLIKE, maskToken);
    return masked.length > max ? `${masked.slice(0, max - 1).trimEnd()}…` : masked;
}
