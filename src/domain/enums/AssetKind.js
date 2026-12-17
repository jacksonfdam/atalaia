/**
 * The kinds of asset an operator can ask the Breach Monitor to watch, aligned
 * with the DB `monitored_assets.kind` column.
 *
 *   DOMAIN         — a domain the operator owns (matches it and its subdomains)
 *   EMAIL          — one exact address
 *   EMAIL_PATTERN  — every address at a domain, written "*@company.com"
 *   IP_ADDRESS     — an IPv4 or IPv6 address (matched exactly, not as a prefix)
 *   USERNAME       — a handle used on forums / services
 *   KEYWORD        — a free-text term (project name, internal codename)
 *   HASH           — a password hash to spot in a credential dump
 *   TECHNOLOGY     — a vendor, service or product you depend on; matched by name in
 *                    public breach disclosures. Added by hand, or created from the
 *                    stack when a disclosure names something you use.
 */
export const AssetKind = Object.freeze({
  DOMAIN: 'DOMAIN',
  EMAIL: 'EMAIL',
  EMAIL_PATTERN: 'EMAIL_PATTERN',
  IP_ADDRESS: 'IP_ADDRESS',
  USERNAME: 'USERNAME',
  KEYWORD: 'KEYWORD',
  HASH: 'HASH',
  TECHNOLOGY: 'TECHNOLOGY',
});

/**
 * The kinds the active recon scan can search for as a quoted term, when the
 * operator opts the asset in. The rest stay breach-only: a pattern, a hash or an
 * IP address does not make a useful search query.
 */
export const RECON_TERM_KINDS = Object.freeze([AssetKind.KEYWORD, AssetKind.EMAIL, AssetKind.USERNAME]);

/**
 * @param {string} kind
 * @returns {boolean}
 */
export function isValidAssetKind(kind) {
  return Object.values(AssetKind).includes(kind);
}

/**
 * Normalize a mixed-case kind (e.g. "domain", "Email_Pattern") to the enum
 * value, or null when it is not a kind Atalaia knows — callers reject rather
 * than guess, so a typo never becomes a silently unmatched asset.
 * @param {string} raw
 * @returns {string|null}
 */
export function normalizeAssetKind(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return isValidAssetKind(upper) ? upper : null;
}
