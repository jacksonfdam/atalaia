import { listOverrides, listRuns, setEnabled, clearOverride } from './breachSourceState.js';
import { describeSource } from './breachSourceConfig.js';

/**
 * Every breach source Atalaia can collect from. One list, like feedRegistry: the
 * collect job iterates the enabled vendor sources, and the sources endpoint
 * lists all of them with their status, so a source can never run but be
 * invisible, or vice versa.
 *
 * `kind` separates the legitimate collection modes:
 *   - 'manual' — operator-driven import ("you drive, one page at a time"); it is
 *     pushed to, never fetched from, so it has no autonomous collection.
 *   - 'open'   — free or individually keyed public/local source (no corporate
 *     contract required).
 *   - 'vendor' — a licensed intel API Atalaia queries; the vendor runs the
 *     restricted collection under its own compliance.
 * `tier` ('premium' for vendor feeds, 'standard' for manual/open) feeds the
 * severity classifier.
 *
 * @typedef {object} BreachSourceDescriptor
 * @property {string} name
 * @property {string} label
 * @property {'manual'|'open'|'vendor'|'browser'} kind
 * @property {'premium'|'standard'} tier
 * @property {() => Promise<object>} load
 * @property {boolean} defaultEnabled
 * @property {boolean} [requiresKey]
 * @property {string} [disabledReason]
 */

/** @type {BreachSourceDescriptor[]} */
const REGISTRY = [
    {
        name: 'manual',
        label: 'Manual import',
        kind: 'manual',
        tier: 'standard',
        load: () => import('./sources/manualImport.js'),
        defaultEnabled: true,
    },
    {
        name: 'pwnedpasswords',
        label: 'HIBP Pwned Passwords',
        kind: 'open',
        tier: 'standard',
        load: () => import('./sources/pwnedPasswords.js'),
        defaultEnabled: true,
    },
    {
        name: 'hibp',
        label: 'Have I Been Pwned',
        kind: 'open',
        tier: 'standard',
        requiresKey: true,
        load: () => import('./sources/hibp.js'),
        defaultEnabled: false,
        disabledReason: 'Requires an individual HIBP API key to enable.',
    },
    {
        name: 'reddit',
        label: 'Reddit (breach chatter)',
        kind: 'open',
        tier: 'standard',
        load: () => import('./sources/reddit.js'),
        defaultEnabled: false,
        disabledReason: 'Add at least one subreddit in the console to enable.',
    },
    {
        name: 'localdataset',
        label: 'Local dataset',
        kind: 'open',
        tier: 'standard',
        load: () => import('./sources/localDataset.js'),
        defaultEnabled: false,
        disabledReason: 'Set BREACH_LOCAL_DATASET_DIR to a directory of breach files to enable.',
    },
    {
        name: 'disclosurefeed',
        label: 'Public breach disclosures',
        kind: 'open',
        tier: 'standard',
        load: () => import('./sources/disclosureFeed.js'),
        defaultEnabled: false,
        disabledReason: 'Off by default. Reads HIBP\'s public breach list (no key) and keeps disclosures at services in your stack or on your domains.',
    },
    {
        name: 'ransomwarelive',
        label: 'Ransomware.live (victim listings)',
        kind: 'open',
        tier: 'standard',
        load: () => import('./sources/ransomwareLive.js'),
        defaultEnabled: false,
        disabledReason: 'Free public API, no key needed; its terms may restrict commercial use — add a PRO key for that.',
    },
    {
        name: 'ransomlook',
        label: 'RansomLook (victim listings)',
        kind: 'open',
        tier: 'standard',
        load: () => import('./sources/ransomLook.js'),
        defaultEnabled: false,
        disabledReason: 'Free public API, no key needed. Reads the latest posts and matches them locally.',
    },
    {
        name: 'ransomwarefeeds',
        label: 'Ransomware RSS feeds (dark-web catalog)',
        kind: 'open',
        tier: 'standard',
        load: () => import('./sources/ransomwareFeeds.js'),
        defaultEnabled: false,
        disabledReason: 'Follows the ransomware RSS feeds listed in the dark-web catalog. Onion feeds need Tor.',
    },
    {
        name: 'darkwebsearch',
        label: 'Dark-web search (onion engines)',
        kind: 'open',
        tier: 'standard',
        load: () => import('./sources/darkwebSearch.js'),
        defaultEnabled: false,
        disabledReason: 'Searches onion search engines over Tor for your domains and opted-in terms; reads result titles only, never the pages. Needs Tor.',
    },
    {
        name: 'ransomwareleaksites',
        label: 'Ransomware leak sites (over Tor)',
        kind: 'open',
        tier: 'standard',
        load: () => import('./sources/ransomwareLeakSites.js'),
        defaultEnabled: false,
        disabledReason: 'Visits ransomware group leak sites over Tor (read-only, text only). Requires TOR_SOCKS_URL.',
    },
    {
        name: 'spycloud',
        label: 'SpyCloud',
        kind: 'vendor',
        tier: 'premium',
        load: () => import('./sources/spycloud.js'),
        defaultEnabled: false,
        disabledReason: 'Licensed vendor. Set a SpyCloud API key to enable.',
    },
    {
        name: 'recordedfuture',
        label: 'Recorded Future',
        kind: 'vendor',
        tier: 'premium',
        load: () => import('./sources/recordedFuture.js'),
        defaultEnabled: false,
        disabledReason: 'Licensed vendor. Set a Recorded Future API key to enable.',
    },
    {
        name: 'flashpoint',
        label: 'Flashpoint',
        kind: 'vendor',
        tier: 'premium',
        load: () => import('./sources/flashpoint.js'),
        defaultEnabled: false,
        disabledReason: 'Licensed vendor. Set a Flashpoint API key to enable.',
    },
    {
        name: 'intel471',
        label: 'Intel 471',
        kind: 'vendor',
        tier: 'premium',
        load: () => import('./sources/intel471.js'),
        defaultEnabled: false,
        disabledReason: 'Licensed vendor. Set an Intel 471 API key to enable.',
    },
    {
        name: 'darkforums',
        label: 'DarkForums',
        kind: 'browser',
        tier: 'standard',
        load: () => import('./sources/darkforums.js'),
        defaultEnabled: false,
        disabledReason: 'Operator-authorized Playwright login. Set your forum credentials to enable.',
    },
    {
        name: 'breachforums',
        label: 'BreachForums (seized — likely defunct)',
        kind: 'browser',
        tier: 'standard',
        load: () => import('./sources/breachforums.js'),
        defaultEnabled: false,
        disabledReason: 'Seized Oct 2025; no verified current site — DarkForums is the live successor. Enable only if you have authorized access to a revived instance.',
    },
    {
        name: 'xss',
        label: 'XSS.is',
        kind: 'browser',
        tier: 'standard',
        load: () => import('./sources/xss.js'),
        defaultEnabled: false,
        disabledReason: 'Operator-authorized Playwright login. Set your forum credentials to enable.',
    },
    {
        name: 'exploit',
        label: 'Exploit.in',
        kind: 'browser',
        tier: 'standard',
        load: () => import('./sources/exploit.js'),
        defaultEnabled: false,
        disabledReason: 'Operator-authorized Playwright login. Set your forum credentials to enable.',
    },
    {
        name: 'leakforum',
        label: 'Leakforum',
        kind: 'browser',
        tier: 'standard',
        load: () => import('./sources/leakforum.js'),
        defaultEnabled: false,
        disabledReason: 'Operator-authorized Playwright login. Set your forum credentials to enable.',
    },
    {
        name: 'darknetarmy',
        label: 'DarkNetArmy',
        kind: 'browser',
        tier: 'standard',
        load: () => import('./sources/darknetarmy.js'),
        defaultEnabled: false,
        disabledReason: 'Operator-authorized Playwright session. Its login has a CAPTCHA, so sign in by hand and store a session to enable.',
    },
    {
        name: 'playwright',
        label: 'Custom forum (Playwright)',
        kind: 'browser',
        tier: 'standard',
        load: () => import('./sources/playwrightForum.js'),
        defaultEnabled: false,
        disabledReason: 'Operator-authorized Playwright login. Set credentials and a login/search recipe to enable.',
    },
];

/**
 * Turn a descriptor into something callable. The module is imported on use. A
 * vendor source exports `fetch(assets)` and `unconfiguredReason()`; a manual
 * source has neither autonomous fetch nor a key, so both degrade safely.
 */
function bind(source) {
    return {
        ...source,
        fetch: async assets => {
            const module = await source.load();
            return module.fetch ? module.fetch(assets) : [];
        },
        unconfiguredReason: async () => {
            const module = await source.load();
            return module.unconfiguredReason ? module.unconfiguredReason() : null;
        },
        // Optional: how a configured source is running right now (a fallback, say).
        statusNote: async () => {
            const module = await source.load();
            return module.statusNote ? module.statusNote() : null;
        },
    };
}

/** The registry with operator overrides applied. */
export async function listSources() {
    const [overrides, runs] = await Promise.all([listOverrides(), listRuns()]);

    return REGISTRY.map(source => {
        const override = overrides.get(source.name);
        return {
            lastRun: runs.get(source.name) ?? null,
            ...bind(source),
            enabled: override ? override.enabled : source.defaultEnabled,
            overridden: Boolean(override),
            updatedAt: override?.updatedAt ?? null,
            updatedBy: override?.updatedBy ?? null,
        };
    });
}

/** Enabled sources. */
export async function enabledSources() {
    return (await listSources()).filter(source => source.enabled);
}

/**
 * Enabled autonomous sources (open and vendor) that are actually configured,
 * ready for the collect job. Keyless sources (e.g. Pwned Passwords) are ready
 * whenever enabled; keyed sources with no key are listed but never fetched.
 * @returns {Promise<Array<object & { tier: string }>>}
 */
export async function collectableSources() {
    const sources = (await enabledSources()).filter(
        source => source.kind === 'vendor' || source.kind === 'open' || source.kind === 'browser'
    );
    const ready = [];
    for (const source of sources) {
        const reason = await source.unconfiguredReason();
        if (!reason) ready.push(source);
    }
    return ready;
}

/** @returns {Promise<object|undefined>} */
export async function getSource(name) {
    return (await listSources()).find(source => source.name === name?.toLowerCase());
}

/** Everything the console renders for one source, including its key status. */
export async function describeSourceStatus(source) {
    const [reason, config, statusNote] = await Promise.all([source.unconfiguredReason(), describeSource(source.name), source.statusNote()]);
    return {
        name: source.name,
        label: source.label,
        kind: source.kind,
        tier: source.tier,
        enabled: source.enabled,
        defaultEnabled: source.defaultEnabled,
        overridden: source.overridden,
        disabledReason: source.disabledReason ?? null,
        unconfiguredReason: reason,
        statusNote,
        // How the last collection run ended: ok, EMPTY (answered with nothing)
        // or failed with its reason. null until the source has run once.
        lastRun: source.lastRun ?? null,
        requiresKey: Boolean(source.requiresKey ?? source.kind === 'vendor'),
        hasKey: config.hasKey,
        keyHint: config.hint,
        envLocked: config.envLocked,
        // Browser (forum) sources authenticate with operator credentials, not a key.
        isBrowser: source.kind === 'browser',
        hasCredentials: config.hasCredentials ?? false,
        credsEnvLocked: config.credsEnvLocked ?? false,
        hasRecipe: config.hasRecipe ?? false,
        hasSession: config.hasSession ?? false,
        // Open sources with a non-secret settings object (the Reddit source's
        // subreddit list) surface it so the console can edit and show it back.
        subreddits: Array.isArray(config.settings?.subreddits) ? config.settings.subreddits : [],
        updatedAt: source.updatedAt,
        updatedBy: source.updatedBy,
    };
}

/**
 * Turn a source on or off. Persisted, survives a restart.
 * @param {string} name @param {boolean} enabled @param {string} [changedBy]
 */
export async function setSourceEnabled(name, enabled, changedBy) {
    const source = await getSource(name);
    if (!source) throw new Error(`Unknown breach source: ${name}`);
    await setEnabled(source.name, enabled, changedBy);
    return getSource(source.name);
}

/** Drop the override so the source follows the registry default again. */
export async function resetSource(name) {
    const source = await getSource(name);
    if (!source) throw new Error(`Unknown breach source: ${name}`);
    await clearOverride(source.name);
    return getSource(source.name);
}
