import { result } from './checkResult.js';
import { TAKEOVER_PROVIDERS } from './takeoverProviders.js';

/**
 * Subdomain takeover checks: a CNAME that still points at something nobody
 * owns any more. Only DNS is read, unless the operator turns the HTTP probe on.
 *
 * Per host exactly one of the three checks can fail; the others are passes, so
 * a host that moves from "target missing" to "provider page" supersedes its
 * old finding instead of leaving two. A CNAME to a provider that resolves and
 * has not been probed is not a finding (that is every healthy site): it is an
 * `unknown` with reason NEEDS_PROBE, counted so the console can say the check
 * is incomplete rather than clean.
 */

export const family = 'takeover';
export const checks = ['takeover.dangling_provider', 'takeover.dangling_cname', 'takeover.provider_error_page'];

export const NEEDS_PROBE = 'needs_probe';
const MAX_HOPS = 8;
const CONCURRENCY = 10;
const DANGLING_CNAME_REASON =
    'target does not exist; a takeover needs the name to be claimable, which is not verified';

const normalise = name => String(name).toLowerCase().replace(/\.$/, '');

/** @param {string} name @returns {import('./takeoverProviders.js').TakeoverProvider|null} */
export function matchProvider(name) {
    const n = normalise(name);
    return (
        TAKEOVER_PROVIDERS.find(p => (p.suffix && (n === p.suffix || n.endsWith(`.${p.suffix}`))) || p.pattern?.test(n)) ?? null
    );
}

async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next;
            next += 1;
            out[i] = await fn(items[i]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out.flat();
}

async function evaluateHost(host, { resolver, probe }) {
    const all = (state, extra = {}) => checks.map(checkId => result({ checkId, subject: host, state, ...extra }));
    const unknown = reason => all('unknown', { reason });
    const only = (failId, failExtra) =>
        checks.map(checkId =>
            checkId === failId ? result({ checkId, subject: host, state: 'fail', ...failExtra }) : result({ checkId, subject: host, state: 'pass' })
        );

    // Follow the CNAME chain.
    const chain = [];
    let current = host;
    let missingHop = false;
    for (;;) {
        const answer = await resolver.cname(current);
        if (answer.status === 'error') return unknown('a DNS lookup failed');
        if (answer.status === 'nxdomain') {
            if (current === host) return all('pass'); // the host itself does not exist: nothing to take over
            missingHop = true;
            break;
        }
        if (answer.status === 'nodata') break;
        const next = normalise(answer.records[0]);
        if (next === host || chain.includes(next)) return unknown('CNAME loop');
        chain.push(next);
        if (chain.length > MAX_HOPS) return unknown(`CNAME chain longer than ${MAX_HOPS} hops`);
        current = next;
    }
    if (chain.length === 0) return all('pass');

    const target = current;
    const provider = matchProvider(target);

    // Does the target exist? Believe NXDOMAIN only if it is seen twice.
    const first = await resolver.a(target);
    if (first.status === 'error') return unknown('a DNS lookup failed');
    const dangling = missingHop || first.status === 'nxdomain';
    if (dangling) {
        const second = await resolver.a(target);
        if (second.status !== 'nxdomain') return unknown('the target answered differently on a second query');
        const evidence = { chain: [host, ...chain], target, proof: 'NXDOMAIN', ...(provider ? { service: provider.service } : {}) };
        return provider
            ? only('takeover.dangling_provider', { evidence })
            : only('takeover.dangling_cname', { verdict: 'unverified', evidence, reason: DANGLING_CNAME_REASON });
    }

    // The target resolves. Only a provider whose unclaimed page can be recognised needs a closer look.
    if (!provider || provider.proof !== 'http') return all('pass');
    // Everything but the provider-page check is a pass; that one could not be told.
    const pageUnknown = reason =>
        checks.map(checkId =>
            checkId === 'takeover.provider_error_page'
                ? result({ checkId, subject: host, state: 'unknown', reason })
                : result({ checkId, subject: host, state: 'pass' })
        );
    if (!probe) return pageUnknown(NEEDS_PROBE);
    const probed = await probe(host, provider);
    if (!probed) return pageUnknown('the HTTP probe could not run');
    // "Not the provider's page" is only proof of a fix when the host answered normally:
    // a 403, 429 or 503 says nothing, and must not clear a confirmed finding.
    if (!probed.matched && !(probed.status >= 200 && probed.status < 400)) {
        return pageUnknown(`the probe was answered with HTTP ${probed.status}`);
    }
    return probed.matched
        ? only('takeover.provider_error_page', {
              evidence: { chain: [host, ...chain], target, service: provider.service, status: probed.status, signature: provider.signature },
          })
        : all('pass');
}

/**
 * @param {{ value: string }} _asset the owned domain (the hosts are its subdomains)
 * @param {{ resolver: object, hosts: string[],
 *           probe?: (host: string, provider: object) => Promise<{ matched: boolean, status: number } | null> }} context
 * @returns {Promise<import('./checkResult.js').CheckResult[]>}
 */
export async function evaluate(_asset, { resolver, hosts, probe }) {
    return mapLimit(hosts, CONCURRENCY, host => evaluateHost(host, { resolver, probe }));
}
