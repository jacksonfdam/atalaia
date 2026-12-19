/**
 * A substring pattern for `ILIKE @pattern ESCAPE '\'`. The term's own `%`, `_`
 * and `\` are escaped, so a search for `100%` means those four characters
 * rather than "anything starting with 100".
 * @param {string} term
 * @returns {string}
 */
export function likePattern(term) {
    return `%${String(term).replace(/[\\%_]/g, char => `\\${char}`)}%`;
}
