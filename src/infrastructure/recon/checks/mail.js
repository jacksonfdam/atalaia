import { result } from './checkResult.js';

/**
 * Mail spoofing checks for one owned domain: SPF, DMARC and DKIM, read from the
 * DNS the operator already publishes. Idea after the mail-security check of
 * kicsiafaszom6-tech/osint-dork-generator (MIT); the rules here are Atalaia's.
 *
 * Contract (checkRegistry.js): one result for every `mail.*` id, every run. A
 * check whose precondition is gone is a pass; a lookup that failed makes every
 * check unknown, so a finding never clears on an error.
 */

export const family = 'mail';
export const checks = [
    'mail.spf_missing',
    'mail.spf_multiple',
    'mail.spf_permissive',
    'mail.spf_neutral',
    'mail.spf_lookup_limit',
    'mail.dmarc_missing',
    'mail.dmarc_invalid',
    'mail.dmarc_monitor_only',
    'mail.dmarc_subdomain_open',
    'mail.dkim_not_found',
];

/** Common DKIM selector names. Selectors are arbitrary, so a miss proves nothing. */
export const DKIM_SELECTORS = Object.freeze([
    'default', 'google', 'selector1', 'selector2', 'k1', 'k2', 'k3', 's1', 's2',
    'mail', 'dkim', 'smtp', 'mandrill', 'mxvault', 'zendesk1', 'zendesk2', 'cm',
]);

const SPF_LOOKUP_LIMIT = 10;
/** A domain that sends no mail is still spoofable, but a missing record there is less urgent. */
const LOWER_WHEN_NO_MAIL = new Set(['mail.spf_missing', 'mail.spf_neutral', 'mail.dmarc_missing']);
const MULTI_PART_SUFFIX = /^(co|com|org|net|gov|edu|ac|or|ne|go|gob|mil)\.[a-z]{2}$/;

const recordsOf = answer => (answer.status === 'ok' ? answer.records : []);

// ── SPF ────────────────────────────────────────────────────────────────────

/** @param {string[]} txtRecords */
export function parseSpf(txtRecords) {
    const spf = txtRecords.filter(r => /^v=spf1(\s|$)/i.test(r.trim()));
    if (spf.length === 0) return { kind: 'none', terms: [] };
    if (spf.length > 1) return { kind: 'multiple', terms: [] };
    const terms = spf[0].trim().split(/\s+/).slice(1);
    let all = null;
    let redirect = null;
    for (const term of terms) {
        const allMatch = /^([+\-~?]?)all$/i.exec(term);
        if (allMatch) all = `${allMatch[1] || '+'}all`;
        const redirectMatch = /^redirect=(.+)$/i.exec(term);
        if (redirectMatch) redirect = redirectMatch[1];
    }
    return { kind: 'ok', record: spf[0].trim(), terms, all, redirect };
}

const LOOKUP_TERM = [/^[+\-~?]?(include|exists):/i, /^redirect=/i, /^[+\-~?]?(a|mx)(:|\/|$)/i, /^[+\-~?]?ptr(:|$)/i];

/**
 * How many DNS-lookup terms an SPF record costs, following include and
 * redirect. Stops, and says why, on a loop, on depth, or past the budget; a
 * failed lookup is reason 'error' (the count is then unknown).
 * @returns {Promise<{ count: number, complete: boolean, reason?: 'loop'|'depth'|'budget'|'error' }>}
 */
export async function countSpfLookups(domain, resolver, { budget = 30, maxDepth = 10 } = {}) {
    let count = 0;

    async function walk(name, path, depth) {
        if (path.includes(name)) return 'loop';
        if (depth > maxDepth) return 'depth';
        const answer = await resolver.txt(name);
        if (answer.status === 'error') return 'error';
        const spf = parseSpf(recordsOf(answer));
        if (spf.kind !== 'ok') return null;
        for (const term of spf.terms) {
            if (!LOOKUP_TERM.some(re => re.test(term))) continue;
            count += 1;
            if (count > budget) return 'budget';
            const target = /^(?:[+\-~?]?include:|redirect=)(.+)$/i.exec(term)?.[1];
            if (target && !target.includes('%')) {
                const reason = await walk(target.toLowerCase(), [...path, name], depth + 1);
                if (reason) return reason;
            }
        }
        return null;
    }

    const reason = await walk(domain, [], 0);
    return reason ? { count, complete: false, reason } : { count, complete: true };
}

// ── DMARC ──────────────────────────────────────────────────────────────────

/** @param {string[]} txtRecords */
export function parseDmarc(txtRecords) {
    const candidates = txtRecords.filter(r => /v\s*=\s*dmarc1/i.test(r));
    if (candidates.length === 0) return { kind: 'none' };
    if (candidates.length > 1) return { kind: 'multiple' };
    const tags = candidates[0]
        .split(';')
        .map(t => t.trim())
        .filter(Boolean)
        .map(t => {
            const i = t.indexOf('=');
            return i < 0 ? [t.toLowerCase(), ''] : [t.slice(0, i).trim().toLowerCase(), t.slice(i + 1).trim().toLowerCase()];
        });
    if (tags[0]?.[0] !== 'v' || tags[0][1] !== 'dmarc1') return { kind: 'invalid', record: candidates[0].trim() };
    const map = Object.fromEntries(tags);
    if (!['none', 'quarantine', 'reject'].includes(map.p)) return { kind: 'invalid', record: candidates[0].trim() };
    return { kind: 'ok', record: candidates[0].trim(), policy: map.p, subdomainPolicy: map.sp ?? null };
}

/**
 * The DMARC record in force for a domain: its own, else its parent's (receivers
 * fall back to the organisational domain). Without a public-suffix list the
 * walk stops at two labels, and never queries a known multi-part suffix
 * (co.uk, com.br) itself: a record published at a suffix is not the domain's.
 */
async function findDmarc(domain, ownAnswer, resolver) {
    const own = parseDmarc(recordsOf(ownAnswer));
    if (own.kind !== 'none') return { parsed: own, from: domain };
    const labels = domain.split('.');
    for (let i = 1; labels.length - i >= 2; i += 1) {
        const parent = labels.slice(i).join('.');
        if (MULTI_PART_SUFFIX.test(parent)) break;
        const answer = await resolver.txt(`_dmarc.${parent}`);
        if (answer.status === 'error') return { error: true };
        const parsed = parseDmarc(recordsOf(answer));
        if (parsed.kind !== 'none') return { parsed, from: parent };
    }
    return { parsed: own, from: null };
}

// ── DKIM ───────────────────────────────────────────────────────────────────

async function dkimStatus(domain, resolver) {
    const answers = await Promise.all(DKIM_SELECTORS.map(s => resolver.txt(`${s}._domainkey.${domain}`)));
    if (answers.some(a => recordsOf(a).some(r => /v=dkim1|(^|;)\s*p=/i.test(r)))) return 'found';
    return answers.some(a => a.status === 'error') ? 'error' : 'missing';
}

// ── evaluation ─────────────────────────────────────────────────────────────

/**
 * @param {{ value: string }} asset an owned domain
 * @param {{ resolver: object }} context
 * @returns {Promise<import('./checkResult.js').CheckResult[]>}
 */
export async function evaluate(asset, { resolver }) {
    const subject = asset.value;
    const domain = subject.toLowerCase();
    const unknownAll = reason => checks.map(checkId => result({ checkId, subject, state: 'unknown', reason }));

    const [spfAnswer, mxAnswer, dmarcAnswer] = await Promise.all([
        resolver.txt(domain),
        resolver.mx(domain),
        resolver.txt(`_dmarc.${domain}`),
    ]);
    if (spfAnswer.status === 'nxdomain' || mxAnswer.status === 'nxdomain') return unknownAll('the domain does not exist');
    if ([spfAnswer, mxAnswer, dmarcAnswer].some(a => a.status === 'error')) return unknownAll('a DNS lookup failed');

    const sendsMail = mxAnswer.status === 'ok' && mxAnswer.records.some(m => m.exchange && m.exchange !== '.');
    const out = [];
    const add = (checkId, state, extra = {}) =>
        out.push(
            result({
                checkId,
                subject,
                state,
                severity: !sendsMail && LOWER_WHEN_NO_MAIL.has(checkId) ? 'LOW' : undefined,
                ...extra,
            })
        );

    // SPF
    const spf = parseSpf(recordsOf(spfAnswer));
    const spfOk = spf.kind === 'ok';
    add('mail.spf_missing', spf.kind === 'none' ? 'fail' : 'pass');
    add('mail.spf_multiple', spf.kind === 'multiple' ? 'fail' : 'pass');
    add('mail.spf_permissive', spfOk && spf.all === '+all' ? 'fail' : 'pass', { evidence: spfOk ? { record: spf.record } : {} });
    add('mail.spf_neutral', spfOk && (spf.all === '?all' || (spf.all === null && !spf.redirect)) ? 'fail' : 'pass', {
        evidence: spfOk ? { record: spf.record } : {},
    });
    if (!spfOk) {
        add('mail.spf_lookup_limit', 'pass');
    } else {
        const lookups = await countSpfLookups(domain, resolver);
        if (lookups.reason === 'error') {
            add('mail.spf_lookup_limit', 'unknown', { reason: 'a DNS lookup failed while counting SPF lookups' });
        } else if (!lookups.complete) {
            add('mail.spf_lookup_limit', 'fail', {
                verdict: 'unverified',
                evidence: { record: spf.record, stoppedBy: lookups.reason },
                reason: `the SPF lookup count could not be completed (${lookups.reason}); a loop or an excessive chain is likely a permanent error`,
            });
        } else {
            add('mail.spf_lookup_limit', lookups.count > SPF_LOOKUP_LIMIT ? 'fail' : 'pass', {
                evidence: { record: spf.record, lookups: lookups.count },
            });
        }
    }

    // DMARC
    const dmarc = await findDmarc(domain, dmarcAnswer, resolver);
    if (dmarc.error) {
        for (const id of checks.filter(c => c.startsWith('mail.dmarc_'))) add(id, 'unknown', { reason: 'a DNS lookup failed' });
    } else {
        const { parsed } = dmarc;
        const evidence = parsed.record ? { record: parsed.record, ...(dmarc.from !== domain ? { inheritedFrom: dmarc.from } : {}) } : {};
        const missing = parsed.kind === 'none';
        add('mail.dmarc_missing', missing ? 'fail' : 'pass', {
            evidence,
        });
        add('mail.dmarc_invalid', parsed.kind === 'multiple' || parsed.kind === 'invalid' ? 'fail' : 'pass', { evidence });
        // A name that inherits its parent's record is held to the parent's sp, not its p.
        const inherited = dmarc.from !== domain;
        const effective = inherited ? (parsed.subdomainPolicy ?? parsed.policy) : parsed.policy;
        add('mail.dmarc_monitor_only', parsed.kind === 'ok' && effective === 'none' ? 'fail' : 'pass', { evidence });
        add(
            'mail.dmarc_subdomain_open',
            !inherited && parsed.kind === 'ok' && parsed.policy !== 'none' && parsed.subdomainPolicy === 'none' ? 'fail' : 'pass',
            { evidence }
        );
    }

    // DKIM: only a domain that receives mail is expected to sign it.
    if (!sendsMail) {
        add('mail.dkim_not_found', 'pass');
    } else {
        const status = await dkimStatus(domain, resolver);
        if (status === 'found') add('mail.dkim_not_found', 'pass');
        else if (status === 'error') add('mail.dkim_not_found', 'unknown', { reason: 'a selector lookup failed' });
        else {
            add('mail.dkim_not_found', 'fail', {
                verdict: 'unverified',
                evidence: { selectorsTried: DKIM_SELECTORS.length },
                reason: `no DKIM key at the ${DKIM_SELECTORS.length} common selectors; selectors are arbitrary, so this proves nothing`,
            });
        }
    }

    return out;
}
