import { Severity } from '../domain/enums/Severity.js';
import { DorkCategory } from '../domain/enums/DorkCategory.js';

/**
 * How bad is a dork hit? Pure, so it can be reasoned about and tested on its
 * own, mirroring the breach matcher's separation of judgement from I/O.
 *
 * Severity is a function of the category alone — what kind of exposure the dork
 * surfaces. Provider fidelity does not move it: a low-fidelity provider runs the
 * dork degraded, which is a question of confidence, so it drives the finding's
 * `verdict` (match vs unverified), not how serious a real hit would be.
 *
 *   credentials / juicy info                 → CRITICAL (immediately useful)
 *   vulnerable files / errors / network data → HIGH     (leaks internals)
 *   leaked data (a watched term on a leak site) → HIGH
 *   login portals / dirs / advisories / footholds → MEDIUM (attack surface)
 *   server detection / devices / other       → LOW      (reconnaissance only)
 */

const BY_CATEGORY = {
    [DorkCategory.FILES_PASSWORDS]: Severity.CRITICAL,
    [DorkCategory.FILES_JUICY_INFO]: Severity.CRITICAL,
    [DorkCategory.BACKUPS]: Severity.CRITICAL,
    [DorkCategory.CONFIGURATION]: Severity.CRITICAL,
    [DorkCategory.SOURCE_CONTROL]: Severity.CRITICAL,
    [DorkCategory.LOGS_DEBUG]: Severity.HIGH,
    [DorkCategory.CLOUD_STORAGE]: Severity.HIGH,
    [DorkCategory.DOCUMENTS]: Severity.MEDIUM,
    [DorkCategory.VULNERABLE_FILES]: Severity.HIGH,
    [DorkCategory.ERROR_MESSAGES]: Severity.HIGH,
    [DorkCategory.NETWORK_VULN_DATA]: Severity.HIGH,
    [DorkCategory.LEAKED_DATA]: Severity.HIGH,
    [DorkCategory.LOGIN_PORTALS]: Severity.MEDIUM,
    [DorkCategory.SENSITIVE_DIRECTORIES]: Severity.MEDIUM,
    [DorkCategory.ADVISORIES_VULNS]: Severity.MEDIUM,
    [DorkCategory.FOOTHOLDS]: Severity.MEDIUM,
    [DorkCategory.WEB_SERVER_DETECTION]: Severity.LOW,
    [DorkCategory.ONLINE_DEVICES]: Severity.LOW,
    [DorkCategory.OTHER]: Severity.LOW,
};

/**
 * @param {{ category?: string }} signal
 * @returns {string} a Severity value
 */
export function classifyDorkSeverity({ category = null } = {}) {
    return BY_CATEGORY[category] ?? Severity.LOW;
}
