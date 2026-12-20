import { listOverrides, setEnabled } from './searchProviderState.js';
import { describeProvider, resolveProviderKey } from './searchProviderConfig.js';

/**
 * Every source the Recon Monitor reads the attack surface from. One list, like
 * the search-provider registry: the collection job runs the collectable ones
 * and the console lists all of them.
 *
 * Every source is passive: it reads a third party's published data (CT logs,
 * internet-scan datasets) and never sends a packet to the target. The whole
 * collection is opt-in (`reconMonitor.surfaceEnabled`, off by default), because
 * each source is told which domains are being watched.
 *
 * On/off overrides and keys share the search providers' tables, keyed by name.
 *
 * @typedef {object} SurfaceSourceDescriptor
 * @property {string} name
 * @property {string} label
 * @property {string[]} kinds        what it reports (see SURFACE_KINDS)
 * @property {boolean} requiresKey  the source cannot run without a key
 * @property {boolean} [keyOptional] a key is accepted and lifts a limit, but the source runs without one
 * @property {boolean} [accumulates] its kinds have no "gone" (an archive does not forget): items are upserted, never reconciled for removal
 * @property {boolean} defaultEnabled
 * @property {string} note           what it sends where, and any licence term the operator must know
 * @property {() => Promise<{ collect: Function }>} load
 */

/** @type {SurfaceSourceDescriptor[]} */
const REGISTRY = [
    {
        name: 'crtsh',
        label: 'crt.sh (Certificate Transparency)',
        kinds: ['subdomain', 'certificate'],
        requiresKey: false,
        defaultEnabled: true,
        note: 'Searches the public Certificate Transparency logs for certificates issued to your domains. Sends each owned domain name to crt.sh. No key.',
        load: () => import('./surface/crtsh.js'),
    },
    {
        name: 'certspotter',
        label: 'Cert Spotter (SSLMate Certificate Transparency)',
        kinds: ['subdomain'],
        requiresKey: false,
        keyOptional: true,
        defaultEnabled: false,
        note: 'A second Certificate Transparency search, so a crt.sh outage does not blind the subdomain list. Sends each owned domain name (and the key, if you set one) to api.certspotter.com. Subdomains only. A key is optional: without one, queries are rate limited by SSLMate. Their terms of use have not been reviewed: check them before enabling this in a commercial deployment.',
        load: () => import('./surface/certspotter.js'),
    },
    // Order matters: the first source to report an item owns it. The keyed Shodan source
    // is richer than InternetDB (transport, product, version), so it comes first.
    {
        name: 'shodan',
        label: 'Shodan (API key)',
        kinds: ['port', 'service'],
        requiresKey: true,
        defaultEnabled: false,
        note: 'Open ports with product and version from Shodan\'s host API, under your own Shodan plan. Asks Shodan about each public address behind your domains; never connects to them.',
        load: () => import('./surface/shodan.js'),
    },
    {
        name: 'internetdb',
        label: 'Shodan InternetDB',
        kinds: ['port', 'service'],
        requiresKey: false,
        defaultEnabled: false,
        note: 'Open ports, CPEs and known CVEs from Shodan\'s own scans, refreshed weekly. Asks InternetDB about each public address behind your domains; never connects to them. No key. Free for non-commercial use only: a commercial deployment needs a Shodan licence, or the keyed Shodan source.',
        load: () => import('./surface/internetDb.js'),
    },
    {
        name: 'rdap',
        label: 'RDAP (domain registration)',
        kinds: ['registrar', 'nameserver', 'status', 'expiry'],
        requiresKey: false,
        defaultEnabled: false,
        note: 'The registry\'s own record of each owned domain: registrar, nameservers, status flags and expiry date, and alerts when the nameservers change or the expiry is near. Asks the domain\'s registry (found through IANA\'s bootstrap file) about the domain name. Reads no contact data and stores none. The asset must be the registered domain: a subdomain has no registration record. No key.',
        load: () => import('./surface/rdap.js'),
    },
    {
        name: 'wayback',
        label: 'Wayback Machine (Internet Archive)',
        kinds: ['archived_host', 'archived_url'],
        requiresKey: false,
        defaultEnabled: false,
        accumulates: true,
        note: 'What the Internet Archive remembers about your owned domains: hostnames it captured and archived URLs that look sensitive (.env, backups, dumps, repositories, admin panels). Sends each owned domain name to web.archive.org and nothing to your hosts; archived copies are never fetched. Results are historical: an archived item says a host or file was once public, never that it is still there, and an archive does not forget, so nothing is ever marked gone. Query strings are never stored. The Archive\'s terms for API clients have not been reviewed: check them before enabling this in a commercial deployment. No key.',
        load: () => import('./surface/wayback.js'),
    },
];

/** Kinds an archive reports: kept out of the live change feeds and counts. */
export const ARCHIVE_KINDS = ['archived_host', 'archived_url'];

export const SURFACE_KINDS = Object.freeze([
    'subdomain', 'certificate', 'port', 'service',
    // Registration facts (RDAP): one item per fact, so a changed nameserver set is a plain add/remove.
    'registrar', 'nameserver', 'status', 'expiry',
    // What the Internet Archive remembers: once public, liveness unknown. Never reconciled for removal.
    'archived_host', 'archived_url',
]);

async function unconfiguredReason(source) {
    if (!source.requiresKey) return null;
    const { apiKey } = await resolveProviderKey(source.name);
    return apiKey ? null : 'No API key configured';
}

/** The registry with operator overrides applied. */
export async function listSurfaceSources() {
    const overrides = await listOverrides();
    return REGISTRY.map(source => {
        const override = overrides.get(source.name);
        return {
            ...source,
            enabled: override ? override.enabled : source.defaultEnabled,
            collect: async (asset, context) => (await source.load()).collect(asset, context),
        };
    });
}

/** Enabled sources that can run now (a key present where one is needed), in registry order. */
export async function collectableSurfaceSources() {
    const ready = [];
    for (const source of await listSurfaceSources()) {
        if (source.enabled && !(await unconfiguredReason(source))) ready.push(source);
    }
    return ready;
}

/** What the console shows for each source, key status included. */
export async function describeSurfaceSources() {
    const sources = await listSurfaceSources();
    return Promise.all(
        sources.map(async source => {
            const cfg = source.requiresKey || source.keyOptional ? await describeProvider(source.name) : null;
            return {
                name: source.name,
                label: source.label,
                kinds: source.kinds,
                note: source.note,
                enabled: source.enabled,
                defaultEnabled: source.defaultEnabled,
                requiresKey: source.requiresKey,
                keyOptional: source.keyOptional === true,
                unconfiguredReason: await unconfiguredReason(source),
                hasKey: cfg?.hasKey ?? false,
                keyHint: cfg?.hint ?? null,
                envLocked: cfg?.envLocked ?? false,
            };
        })
    );
}

/** @param {string} name */
export function isSurfaceSource(name) {
    return REGISTRY.some(source => source.name === name);
}

/** Whether a source accepts a key at all (required or optional). @param {string} name */
export function surfaceSourceTakesKey(name) {
    const source = REGISTRY.find(entry => entry.name === name);
    return source?.requiresKey === true || source?.keyOptional === true;
}

/** Turn a source on or off. Persisted. */
export async function setSurfaceSourceEnabled(name, enabled, changedBy) {
    if (!isSurfaceSource(name)) throw new Error(`Unknown surface source: ${name}`);
    await setEnabled(name, enabled, changedBy);
}
