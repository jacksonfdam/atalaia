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
 * @property {string[]} kinds        what it reports: subdomain, certificate, port, service
 * @property {boolean} requiresKey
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
        name: 'internetdb',
        label: 'Shodan InternetDB',
        kinds: ['port', 'service'],
        requiresKey: false,
        defaultEnabled: false,
        note: 'Open ports, CPEs and known CVEs from Shodan\'s own scans, refreshed weekly. Asks InternetDB about each public address behind your domains; never connects to them. No key. Free for non-commercial use only: a commercial deployment needs a Shodan licence, or the keyed Shodan source.',
        load: () => import('./surface/internetDb.js'),
    },
    {
        name: 'shodan',
        label: 'Shodan (API key)',
        kinds: ['port', 'service'],
        requiresKey: true,
        defaultEnabled: false,
        note: 'Open ports with product and version from Shodan\'s host API, under your own Shodan plan. Asks Shodan about each public address behind your domains; never connects to them.',
        load: () => import('./surface/shodan.js'),
    },
];

export const SURFACE_KINDS = Object.freeze([
    'subdomain', 'certificate', 'port', 'service',
    // Registration facts (RDAP): one item per fact, so a changed nameserver set is a plain add/remove.
    'registrar', 'nameserver', 'status', 'expiry',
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
            const cfg = source.requiresKey ? await describeProvider(source.name) : null;
            return {
                name: source.name,
                label: source.label,
                kinds: source.kinds,
                note: source.note,
                enabled: source.enabled,
                defaultEnabled: source.defaultEnabled,
                requiresKey: source.requiresKey,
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

/** @param {string} name */
export function surfaceSourceRequiresKey(name) {
    return REGISTRY.find(source => source.name === name)?.requiresKey === true;
}

/** Turn a source on or off. Persisted. */
export async function setSurfaceSourceEnabled(name, enabled, changedBy) {
    if (!isSurfaceSource(name)) throw new Error(`Unknown surface source: ${name}`);
    await setEnabled(name, enabled, changedBy);
}
