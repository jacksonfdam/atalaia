import { AssetKind } from '../domain/enums/AssetKind.js';

/**
 * Does a monitored asset appear in a piece of collected content?
 *
 * Pure: no database, no network. It enforces the same rule as the advisory
 * matcher — nothing unverified is claimed. A clear, bounded hit is a `match`; a
 * plausible but unprovable one (a too-short username, a near-miss) is
 * `unverified` with a reason; anything else is `no_match` and never becomes a
 * finding.
 *
 * When the match sits next to a credential (`email:password`, `user:pass`), the
 * secret is detected and classified (plaintext vs hash) so severity can reflect
 * it — but the raw secret is only ever returned masked.
 */

const HEX = /^[0-9a-f]+$/i;
const HASH_LENGTHS = new Set([32, 40, 56, 64, 96, 128]); // md5, sha1, sha224, sha256, sha384, sha512
const MAX_EXCERPT = 200;
const SEPARATORS = [':', ';', '|', '\t', ','];

/** Content as text, from a string or a `{ text }` / `{ raw }` item. */
function toText(content) {
    if (content == null) return '';
    if (typeof content === 'string') return content;
    return String(content.text ?? content.raw ?? '');
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Bounded Levenshtein: stops counting once the distance exceeds `max`. */
export function levenshtein(a, b, max = 1) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > max) return max + 1;

    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const curr = [i];
        let best = i;
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
            best = Math.min(best, curr[j]);
        }
        if (best > max) return max + 1;
        prev = curr;
    }
    return prev[b.length];
}

/** The password-looking token after an asset match, with its kind. */
export function extractCredential(line, matchedToken) {
    const idx = line.toLowerCase().indexOf(matchedToken.toLowerCase());
    if (idx === -1) return null;

    let rest = line.slice(idx + matchedToken.length);
    const sep = SEPARATORS.find(s => rest.startsWith(s));
    if (!sep) return null;

    rest = rest.slice(sep.length);
    const secret = rest.split(/[\s|,;:]/)[0]?.trim();
    if (!secret) return null;

    const kind = HEX.test(secret) && HASH_LENGTHS.has(secret.length) ? 'hash' : 'plaintext';
    return { secret, kind };
}

/** Mask the secret in a matched line so the line is safe to store and alert on. */
export function maskLine(line, matchedToken) {
    const credential = extractCredential(line, matchedToken);
    const trimmed = line.trim().slice(0, MAX_EXCERPT);
    if (!credential) return trimmed;
    // Replace the secret with dots, keep the first two chars as a weak anchor.
    const shown = credential.secret.length <= 2 ? '' : credential.secret.slice(0, 2);
    return trimmed.replace(credential.secret, `${shown}••••`).slice(0, MAX_EXCERPT);
}

/**
 * A regex locating the asset within a line, per kind. Returns null for kinds
 * matched differently (fuzzy keyword/username), handled by the caller.
 */
function exactMatcher(asset) {
    const value = String(asset.value ?? '').toLowerCase();

    switch (asset.kind) {
        case AssetKind.DOMAIN:
            // The domain or any subdomain of it, not a token that merely ends
            // with it (so acme.com does not match notacme.com), nor one that
            // carries on past it (acme.com.au is someone else's domain).
            return new RegExp(`(?:^|[^a-z0-9.-])((?:[a-z0-9-]+\\.)*${escapeRegExp(value)})(?!\\.?[a-z0-9-])`, 'i');
        case AssetKind.EMAIL:
            return new RegExp(`(?:^|[^a-z0-9._%+-])(${escapeRegExp(value)})(?![a-z0-9._%+-])`, 'i');
        case AssetKind.EMAIL_PATTERN: {
            // "*@company.com" → any local part at that domain.
            const domain = value.replace(/^\*?@/, '');
            return new RegExp(`([a-z0-9._%+-]+@${escapeRegExp(domain)})(?![a-z0-9._%+-])`, 'i');
        }
        case AssetKind.IP_ADDRESS: {
            // Exact address, never a prefix: 192.168.1.1 must not match
            // 192.168.1.10, and ::1 must not match ::10. IPv6 carries colons,
            // so its boundary admits hex and colon; IPv4's admits digits and dot.
            const boundary = value.includes(':') ? '0-9a-f:' : '0-9.';
            return new RegExp(`(?:^|[^${boundary}])(${escapeRegExp(value)})(?![${boundary}])`, 'i');
        }
        case AssetKind.HASH:
            return new RegExp(`(?:^|[^0-9a-f])(${escapeRegExp(value)})(?![0-9a-f])`, 'i');
        case AssetKind.USERNAME:
        case AssetKind.KEYWORD:
        case AssetKind.TECHNOLOGY:
            // Word-boundary token match.
            return new RegExp(`(?:^|[^a-z0-9_])(${escapeRegExp(value)})(?![a-z0-9_])`, 'i');
        default:
            return null;
    }
}

const noMatch = { verdict: 'no_match', matchKind: null, excerpt: null, evidenceHint: null, secret: null, reason: null };

/**
 * @param {{ kind: string, value: string, pattern?: string }} asset
 * @param {string|{text?:string, raw?:string}} content
 * @returns {{ verdict:'match'|'no_match'|'unverified', matchKind:'exact'|'fuzzy'|null,
 *            excerpt:string|null, evidenceHint:string|null,
 *            secret:'plaintext'|'hash'|null, reason:string|null }}
 */
export function evaluateAssetMatch(asset, content) {
    const value = String(asset?.value ?? '').toLowerCase();
    if (!value) return { ...noMatch, verdict: 'no_match', reason: 'Asset has no value' };

    const text = toText(content);
    if (!text) return noMatch;

    const lines = text.split(/\r?\n/);
    const matcher = exactMatcher(asset);

    // Exact path.
    if (matcher) {
        for (const line of lines) {
            const found = line.match(matcher);
            if (!found) continue;

            // A username is a common word; a short one matched in isolation is
            // not evidence, so it is surfaced as unverified rather than claimed.
            if (asset.kind === AssetKind.USERNAME && value.length < 4) {
                return {
                    verdict: 'unverified',
                    matchKind: 'exact',
                    excerpt: line.trim().slice(0, MAX_EXCERPT),
                    evidenceHint: line.trim().slice(0, MAX_EXCERPT),
                    secret: null,
                    reason: `Username "${asset.value}" is too short to match confidently`,
                };
            }

            const token = found[1] ?? value;
            const credential = extractCredential(line, token);
            return {
                verdict: 'match',
                matchKind: 'exact',
                excerpt: line.trim().slice(0, MAX_EXCERPT),
                evidenceHint: maskLine(line, token),
                secret: credential?.kind ?? null,
                reason: null,
            };
        }
    }

    // Fuzzy path for keywords/usernames: a token within edit distance 1, long
    // enough that a near-miss is unlikely to be coincidence.
    if (asset.kind === AssetKind.KEYWORD || asset.kind === AssetKind.USERNAME) {
        if (value.length >= 6) {
            for (const line of lines) {
                for (const token of line.toLowerCase().split(/[^a-z0-9_]+/)) {
                    if (token && token !== value && levenshtein(token, value, 1) <= 1) {
                        return {
                            verdict: 'unverified',
                            matchKind: 'fuzzy',
                            excerpt: line.trim().slice(0, MAX_EXCERPT),
                            evidenceHint: line.trim().slice(0, MAX_EXCERPT),
                            secret: null,
                            reason: `Near-miss of "${asset.value}" ("${token}"); confirm before acting`,
                        };
                    }
                }
            }
        }
    }

    return noMatch;
}
