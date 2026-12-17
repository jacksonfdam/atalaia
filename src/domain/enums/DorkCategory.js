/**
 * The Google Hacking Database categories a dork template can belong to, aligned
 * with the DB `dork_templates.category` column. The category is the base signal
 * the severity classifier reads and the axis the catalog filters on.
 *
 *   FILES_JUICY_INFO     — files containing juicy info (configs, backups, keys)
 *   FILES_PASSWORDS      — files containing passwords / credentials
 *   SENSITIVE_DIRECTORIES— exposed or listable directories
 *   LOGIN_PORTALS        — admin / login pages
 *   WEB_SERVER_DETECTION — server banners and fingerprints
 *   ERROR_MESSAGES       — stack traces and error pages that leak internals
 *   VULNERABLE_FILES     — files tied to a known vulnerability
 *   ADVISORIES_VULNS     — advisories and vulnerability notices
 *   NETWORK_VULN_DATA    — network or vulnerability scan data
 *   FOOTHOLDS            — entry points an attacker uses to get a foothold
 *   ONLINE_DEVICES       — internet-connected devices (cameras, printers)
 *   LEAKED_DATA          — an opted-in term found on a leak site or own domain
 *   BACKUPS              — backup copies and editor leftovers served as files
 *   CONFIGURATION        — config files (ini, yaml, compose, htpasswd) holding secrets
 *   LOGS_DEBUG           — application and server logs reachable by URL
 *   DOCUMENTS            — internal documents and spreadsheets that are indexed
 *   SOURCE_CONTROL       — exposed .git / .svn / .hg metadata
 *   CLOUD_STORAGE        — public storage buckets and pages that point at them
 *   OTHER                — anything the snapshot does not map to the above
 */
export const DorkCategory = Object.freeze({
  FILES_JUICY_INFO: 'FILES_JUICY_INFO',
  FILES_PASSWORDS: 'FILES_PASSWORDS',
  SENSITIVE_DIRECTORIES: 'SENSITIVE_DIRECTORIES',
  LOGIN_PORTALS: 'LOGIN_PORTALS',
  WEB_SERVER_DETECTION: 'WEB_SERVER_DETECTION',
  ERROR_MESSAGES: 'ERROR_MESSAGES',
  VULNERABLE_FILES: 'VULNERABLE_FILES',
  ADVISORIES_VULNS: 'ADVISORIES_VULNS',
  NETWORK_VULN_DATA: 'NETWORK_VULN_DATA',
  FOOTHOLDS: 'FOOTHOLDS',
  ONLINE_DEVICES: 'ONLINE_DEVICES',
  LEAKED_DATA: 'LEAKED_DATA',
  BACKUPS: 'BACKUPS',
  CONFIGURATION: 'CONFIGURATION',
  LOGS_DEBUG: 'LOGS_DEBUG',
  DOCUMENTS: 'DOCUMENTS',
  SOURCE_CONTROL: 'SOURCE_CONTROL',
  CLOUD_STORAGE: 'CLOUD_STORAGE',
  OTHER: 'OTHER',
});

/**
 * @param {string} category
 * @returns {boolean}
 */
export function isValidDorkCategory(category) {
  return Object.values(DorkCategory).includes(category);
}

/**
 * Normalize a mixed-case category (e.g. "login_portals") to the enum value, or
 * null when it is not one Atalaia knows — callers reject or fall back to OTHER
 * rather than guess, so a typo never becomes a silently uncategorized dork.
 * @param {string} raw
 * @returns {string|null}
 */
export function normalizeDorkCategory(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return isValidDorkCategory(upper) ? upper : null;
}
