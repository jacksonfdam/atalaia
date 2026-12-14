import { listOverrides, setEnabled, clearOverride } from './searchProviderState.js';
import { describeProvider, resolveProviderKey } from './searchProviderConfig.js';

/**
 * Every search provider the Recon Monitor can query through. One list, like
 * feedRegistry / breachSourceRegistry: the scan iterates the collectable
 * providers and the providers endpoint lists all of them, so a provider can
 * never run but be invisible, or vice versa.
 *
 * `fidelity` is how faithfully the provider runs dork operators, and it drives a
 * finding's verdict — a high-fidelity provider (proxied Google) yields `match`,
 * a low-fidelity one (Google CSE, which drops many operators) yields
 * `unverified`. All providers default off: active mode is opt-in and needs a key.
 *
 * @typedef {object} SearchProviderDescriptor
 * @property {string} name
 * @property {string} label
 * @property {'high'|'medium'|'low'} fidelity
 * @property {() => Promise<object>} load
 * @property {boolean} defaultEnabled
 * @property {string} [disabledReason]
 */

/** @type {SearchProviderDescriptor[]} */
const REGISTRY = [
    {
        name: 'serpapi',
        label: 'SerpAPI (proxied Google)',
        fidelity: 'high',
        load: () => import('./providers/serpApi.js'),
        defaultEnabled: false,
        disabledReason: 'Paid provider, runs dorks faithfully. Set a SerpAPI key to enable.',
    },
    {
        name: 'bing',
        label: 'Bing Web Search',
        fidelity: 'medium',
        load: () => import('./providers/bing.js'),
        defaultEnabled: false,
        disabledReason: 'Set a Bing Web Search key to enable.',
    },
    {
        name: 'googlecse',
        label: 'Google Custom Search',
        fidelity: 'low',
        load: () => import('./providers/googleCse.js'),
        defaultEnabled: false,
        disabledReason: 'Cheap, but drops many dork operators (findings are unverified). Set a CSE key to enable.',
    },
];

/**
 * Whether a provider has an effective key — the one question that decides if it
 * can run. Unlike a breach source (a manual source has no key concept), every
 * search provider is configured the same way, so the check lives here rather
 * than in each provider module, and `collectableProviders` needs no module load.
 * @param {string} name
 * @returns {Promise<string|null>} a reason it cannot run, or null when ready
 */
async function unconfiguredReason(name) {
    const { apiKey } = await resolveProviderKey(name);
    return apiKey ? null : 'No API key configured';
}

/**
 * Turn a descriptor into something callable. The module is imported on use (only
 * at scan time). A provider module exports `search(query, opts)`.
 */
function bind(provider) {
    return {
        ...provider,
        search: async (queryString, opts) => {
            const module = await provider.load();
            return module.search ? module.search(queryString, opts) : { results: [] };
        },
    };
}

/** The registry with operator overrides applied. */
export async function listProviders() {
    const overrides = await listOverrides();
    return REGISTRY.map(provider => {
        const override = overrides.get(provider.name);
        return {
            ...bind(provider),
            enabled: override ? override.enabled : provider.defaultEnabled,
            overridden: Boolean(override),
            updatedAt: override?.updatedAt ?? null,
            updatedBy: override?.updatedBy ?? null,
        };
    });
}

/** Enabled providers. */
export async function enabledProviders() {
    return (await listProviders()).filter(provider => provider.enabled);
}

/**
 * Enabled providers that are actually configured (a key present), ready for the
 * scan. A provider with no key is listed but never queried — the active-mode gate.
 * @returns {Promise<Array<object>>}
 */
export async function collectableProviders() {
    const providers = await enabledProviders();
    const ready = [];
    for (const provider of providers) {
        if (!(await unconfiguredReason(provider.name))) ready.push(provider);
    }
    return ready;
}

/** @param {string} name @returns {Promise<object|undefined>} */
export async function getProvider(name) {
    return (await listProviders()).find(provider => provider.name === name?.toLowerCase());
}

/** Everything the console renders for one provider, including its key status. */
export async function describeProviderStatus(provider) {
    const [reason, cfg] = await Promise.all([unconfiguredReason(provider.name), describeProvider(provider.name)]);
    return {
        name: provider.name,
        label: provider.label,
        fidelity: provider.fidelity,
        enabled: provider.enabled,
        defaultEnabled: provider.defaultEnabled,
        overridden: provider.overridden,
        disabledReason: provider.disabledReason ?? null,
        unconfiguredReason: reason,
        hasKey: cfg.hasKey,
        keyHint: cfg.hint,
        envLocked: cfg.envLocked,
        editable: cfg.editable,
        updatedAt: provider.updatedAt,
        updatedBy: provider.updatedBy,
    };
}

/** Turn a provider on or off. Persisted, survives a restart. */
export async function setProviderEnabled(name, enabled, changedBy) {
    const provider = await getProvider(name);
    if (!provider) throw new Error(`Unknown search provider: ${name}`);
    await setEnabled(provider.name, enabled, changedBy);
    return getProvider(provider.name);
}

/** Drop the override so the provider follows the registry default again. */
export async function resetProvider(name) {
    const provider = await getProvider(name);
    if (!provider) throw new Error(`Unknown search provider: ${name}`);
    await clearOverride(provider.name);
    return getProvider(provider.name);
}
