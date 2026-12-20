/**
 * Every check family the Recon Monitor runs. One list: the run reads it and
 * nothing else names a family. A new family is one file plus one entry here.
 *
 * A family's `load()` resolves to a module exporting
 *   evaluate(asset, { resolver, hosts, probe }) -> Promise<CheckResult[]>
 * and emits one result for every id in `checks`, for every subject it
 * evaluates (a check whose precondition is gone is a pass, not silence).
 *
 * @typedef {object} CheckFamily
 * @property {string} family
 * @property {string[]} checks
 * @property {() => Promise<{ evaluate: Function }>} load
 */

import * as mail from './mail.js';
import * as takeover from './takeover.js';

/** @type {CheckFamily[]} */
export const CHECK_FAMILIES = [
    { family: mail.family, checks: mail.checks, load: async () => mail },
    { family: takeover.family, checks: takeover.checks, load: async () => takeover },
];

export const SEVERITY_RANK = Object.freeze({ UNKNOWN: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 });
