import { loadSeed } from '../dorkCatalog.js';

/**
 * Sensitive-path rules for archived URLs, derived from the dork catalog so it
 * stays the only list of what is worth flagging.
 *
 * A catalog template is a Google query, mostly about page *content* (`intext:`),
 * which cannot be tested against a URL. A rule is built from the template's
 * URL-visible operators only: `ext:`/`filetype:` (the extension of the last path
 * segment) and `inurl:` (a path substring). Everything else is dropped, so a
 * rule is deliberately broader than its template: it flags "an archived .sql
 * file", not "a .sql file containing INSERT INTO". A template with no URL-visible
 * test yields no rule.
 *
 * Grammar: space-separated terms are AND; a parenthesised `OR` group is any-of,
 * and is dropped whole if any alternative in it cannot be tested against a URL
 * (or if it mixes ext and inurl), because an any-of with an untestable member
 * cannot be checked; `-` negations are dropped.
 */

// Shorter inurl values ("api", "x") would match half the web.
const MIN_INURL_LENGTH = 4;

/** Top-level tokens: a parenthesised group, or a word (quotes keep spaces together). */
function tokenize(text) {
    const tokens = [];
    let i = 0;
    while (i < text.length) {
        if (/\s/.test(text[i])) { i += 1; continue; }
        if (text[i] === '(') {
            let depth = 0;
            let j = i;
            let quoted = false;
            for (; j < text.length; j += 1) {
                if (text[j] === '"') quoted = !quoted;
                else if (!quoted && text[j] === '(') depth += 1;
                else if (!quoted && text[j] === ')' && --depth === 0) break;
            }
            tokens.push({ group: text.slice(i + 1, j) });
            i = j + 1;
        } else {
            let j = i;
            let quoted = false;
            for (; j < text.length && (quoted || !/\s/.test(text[j])); j += 1) if (text[j] === '"') quoted = !quoted;
            tokens.push({ word: text.slice(i, j) });
            i = j;
        }
    }
    return tokens;
}

/** `op:value` to `{ op, value }`, or null for a bare word or a negation. */
function parseTerm(word) {
    if (word.startsWith('-')) return null;
    const match = /^([a-z]+):(.*)$/i.exec(word);
    if (!match) return null;
    return { op: match[1].toLowerCase(), value: match[2].replace(/^"|"$/g, '').toLowerCase() };
}

const toTest = ({ op, value }) => (op === 'ext' || op === 'filetype' ? { ext: [value] } : { inurl: [value] });
const isUrlOp = term => term && ['ext', 'filetype', 'inurl'].includes(term.op) && term.value !== '';

/**
 * The URL tests of a dork.
 * @param {string} dork
 * @returns {Array<{ ext: string[] } | { inurl: string[] }>}
 */
export function parseUrlTests(dork) {
    const tests = [];
    for (const token of tokenize(String(dork))) {
        if (token.word !== undefined) {
            const term = parseTerm(token.word);
            if (isUrlOp(term)) tests.push(toTest(term));
            continue;
        }
        const words = tokenize(token.group);
        if (words.some(w => w.group !== undefined)) continue;
        const terms = words.map(w => w.word).filter(w => w !== 'OR' && w !== '|').map(parseTerm);
        if (terms.length === 0 || !terms.every(isUrlOp)) continue;
        const ext = terms.filter(t => t.op !== 'inurl').map(t => t.value);
        const inurl = terms.filter(t => t.op === 'inurl').map(t => t.value);
        if (ext.length > 0 && inurl.length > 0) continue;
        if (ext.length > 0) tests.push({ ext });
        else tests.push({ inurl });
    }
    return tests
        .map(test => (test.inurl ? { inurl: test.inurl.filter(v => v.length >= MIN_INURL_LENGTH) } : test))
        .filter(test => (test.ext ?? test.inurl).length > 0);
}

/**
 * @param {Array<{ externalId, category, title, dork, severityHint }>} templates
 * @returns {Array<{ ruleId: string, category: string, title: string, severityHint: string, tests: Array }>}
 */
export function deriveRules(templates) {
    return templates
        .map(t => ({ ruleId: t.externalId, category: t.category, title: t.title, severityHint: t.severityHint, tests: parseUrlTests(t.dork) }))
        .filter(rule => rule.tests.length > 0);
}

/** The extension of the last path segment; a dotfile such as `.env` has extension `env`. */
function extensionOf(pathname) {
    const segment = pathname.split('/').pop().toLowerCase();
    const dot = segment.lastIndexOf('.');
    return dot === -1 ? '' : segment.slice(dot + 1);
}

/** Whether every test of the rule holds for a URL path. */
export function matchRule(rule, pathname) {
    const path = String(pathname).toLowerCase();
    const extension = extensionOf(path);
    return rule.tests.every(test => (test.ext ? test.ext.includes(extension) : test.inurl.some(value => path.includes(value))));
}

/** The rules for the bundled catalog's domain templates. */
export function loadRules() {
    return deriveRules(loadSeed().filter(t => t.target === 'domain'));
}
