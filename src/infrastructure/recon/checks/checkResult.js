import { checkInfo } from './checkCatalog.js';

/**
 * What one evaluation of one check on one subject says.
 *
 *   state    fail      the problem is there
 *            pass      the problem is not there (a proven fix clears a finding)
 *            unknown   it could not be told; changes nothing, counted in the run
 *   verdict  confirmed the evidence proves it
 *            unverified it is suspected, with a reason; never alerts
 *
 * @typedef {object} CheckResult
 * @property {string} checkId
 * @property {string} subject
 * @property {'pass'|'fail'|'unknown'} state
 * @property {'confirmed'|'unverified'} verdict
 * @property {string} severity
 * @property {object} evidence
 * @property {string|null} reason
 */

const STATES = ['pass', 'fail', 'unknown'];
const VERDICTS = ['confirmed', 'unverified'];

/**
 * @param {{ checkId: string, subject: string, state: string, verdict?: string,
 *           severity?: string, evidence?: object, reason?: string|null }} input
 * @returns {CheckResult}
 */
export function result({ checkId, subject, state, verdict = 'confirmed', severity, evidence = {}, reason = null }) {
    const info = checkInfo(checkId);
    if (!info) throw new Error(`Unknown check: ${checkId}`);
    if (!STATES.includes(state)) throw new Error(`Bad check state: ${state}`);
    if (!VERDICTS.includes(verdict)) throw new Error(`Bad check verdict: ${verdict}`);
    return { checkId, subject, state, verdict, severity: severity ?? info.defaultSeverity, evidence, reason };
}
