import config from './config.js';
import { query, queryAll } from './db/pool.js';
import logger from './logger.js';

/**
 * Runtime settings resolution: environment variable > database > config.json.
 *
 * Environment wins so that a deployment can always pin a value regardless of
 * what someone clicked in the console; the database layer is what the console
 * writes to; config.json remains the committed default.
 */

/**
 * @typedef {object} SettingDescriptor
 * @property {string} key        Dotted path, also the console's field name
 * @property {'boolean'|'string'|'number'} type
 * @property {string} [env]      Environment variable that overrides it
 * @property {(cfg: object) => unknown} fallback  Value from config.json
 * @property {string} label
 * @property {string} [help]
 */

/**
 * Settings the console is allowed to write. Anything absent here is read-only.
 *
 * Email, Slack and the LLM are deliberately not here: provider, credentials,
 * destination and the on/off switch belong together, and splitting them across
 * key/value rows would leave two switches to reconcile. They live in
 * email_config, slack_config and llm_config.
 */
/** @type {SettingDescriptor[]} */
export const WRITABLE_SETTINGS = [
    {
        key: 'cronSchedule',
        type: 'string',
        env: 'CRON_SCHEDULE',
        fallback: cfg => cfg.cronSchedule ?? '0 * * * *',
        label: 'Monitoring schedule',
        help: 'Cron expression. Takes effect on the next service restart.',
    },
    {
        key: 'repositories.autoScan',
        type: 'boolean',
        env: 'REPO_AUTO_SCAN',
        fallback: cfg => cfg.repositories?.autoScan === true,
        label: 'Scheduled repository scanning',
    },
    {
        key: 'repositories.scanCron',
        type: 'string',
        env: 'REPO_SCAN_CRON',
        fallback: cfg => cfg.repositories?.scanCron ?? '0 3 * * *',
        label: 'Repository scan schedule',
    },
    {
        key: 'breachMonitor.enabled',
        type: 'boolean',
        env: 'BREACH_MONITOR_ENABLED',
        fallback: cfg => cfg.breachMonitor?.enabled === true,
        label: 'Breach monitoring',
        help: 'Off by default. When off, breach routes refuse and the collection schedule is unscheduled.',
    },
    {
        key: 'breachMonitor.collectCron',
        type: 'string',
        env: 'BREACH_COLLECT_CRON',
        fallback: cfg => cfg.breachMonitor?.collectCron ?? '0 */6 * * *',
        label: 'Breach collection schedule',
    },
    {
        key: 'breachMonitor.localDatasetDir',
        type: 'string',
        env: 'BREACH_LOCAL_DATASET_DIR',
        fallback: cfg => cfg.breachMonitor?.localDatasetDir ?? '',
        label: 'Local breach dataset directory',
        help: 'Directory of breach dump files scanned offline by the localdataset source.',
    },
    {
        key: 'darkweb.investigationsEnabled',
        type: 'boolean',
        env: 'DARKWEB_INVESTIGATIONS_ENABLED',
        fallback: cfg => cfg.darkweb?.investigationsEnabled === true,
        label: 'Dark-web investigations',
        help: 'Off by default. When on, operators can run on-demand dark-web investigations: the query and the pages read are sent to the configured model provider.',
    },
    {
        key: 'darkweb.previewEnabled',
        type: 'boolean',
        env: 'DARKWEB_PREVIEW_ENABLED',
        fallback: cfg => cfg.darkweb?.previewEnabled === true,
        label: 'Dark-web result previews',
        help: 'Off by default. When on, an investigation result can be previewed: Atalaia fetches that one page over Tor from its server and shows the text once. Nothing is saved.',
    },
    {
        key: 'reconMonitor.enabled',
        type: 'boolean',
        env: 'RECON_MONITOR_ENABLED',
        fallback: cfg => cfg.reconMonitor?.enabled !== false,
        label: 'Recon monitor',
        help: 'On by default. When off, recon routes refuse. Passive catalog/checklist need no provider; active scanning needs a configured search provider.',
    },
    {
        key: 'reconMonitor.scanEnabled',
        type: 'boolean',
        env: 'RECON_SCAN_ENABLED',
        fallback: cfg => cfg.reconMonitor?.scanEnabled === true,
        label: 'Active recon scanning',
        help: 'Off by default. When on (and a search provider is configured), the scan schedule runs catalog dorks against your monitored domains.',
    },
    {
        key: 'reconMonitor.scanCron',
        type: 'string',
        env: 'RECON_SCAN_CRON',
        fallback: cfg => cfg.reconMonitor?.scanCron ?? '0 */12 * * *',
        label: 'Recon scan schedule',
    },
    {
        key: 'reconMonitor.surfaceEnabled',
        type: 'boolean',
        env: 'RECON_SURFACE_ENABLED',
        fallback: cfg => cfg.reconMonitor?.surfaceEnabled === true,
        label: 'Attack surface collection',
        help: 'Off by default. When on, the surface schedule reads subdomains and certificates (Certificate Transparency) and, where a source is enabled, open ports and services from passive internet-scan data for your owned domains. Each source is told the domain names; none sends anything to your hosts.',
    },
    {
        key: 'reconMonitor.surfaceCron',
        type: 'string',
        env: 'RECON_SURFACE_CRON',
        fallback: cfg => cfg.reconMonitor?.surfaceCron ?? '0 4 * * *',
        label: 'Attack surface schedule',
    },
    {
        key: 'reconMonitor.checksEnabled',
        type: 'boolean',
        env: 'RECON_CHECKS_ENABLED',
        fallback: cfg => cfg.reconMonitor?.checksEnabled === true,
        label: 'Recon checks (takeover and mail security)',
        help: 'Off by default. When on, the checks schedule looks up the DNS of your owned domains: CNAMEs that point at a deleted third-party resource (subdomain takeover) and SPF / DMARC / DKIM gaps. It reads public DNS only; findings clear themselves once a later run proves the problem gone.',
    },
    {
        key: 'reconMonitor.checksCron',
        type: 'string',
        env: 'RECON_CHECKS_CRON',
        fallback: cfg => cfg.reconMonitor?.checksCron ?? '30 4 * * *',
        label: 'Recon checks schedule',
    },
    {
        key: 'reconMonitor.takeoverHttpProbe',
        type: 'boolean',
        env: 'RECON_TAKEOVER_HTTP_PROBE',
        fallback: cfg => cfg.reconMonitor?.takeoverHttpProbe === true,
        label: 'Takeover HTTP probe',
        help: 'Off by default. When on, a subdomain whose CNAME points at a provider that shows an error page for unclaimed resources (S3, Bitbucket, Help Scout, Surge) gets one GET request to prove it. That request goes to your own subdomain, to a public address only; private and loopback addresses are refused.',
    },
    {
        key: 'reconMonitor.checksResolvers',
        type: 'string',
        env: 'RECON_CHECKS_RESOLVERS',
        fallback: cfg => cfg.reconMonitor?.checksResolvers ?? '',
        label: 'Recon checks DNS resolvers',
        help: 'Comma-separated resolver addresses (for example 1.1.1.1,9.9.9.9). Empty uses the system resolver. A pinned resolver is told the names being checked.',
    },
    {
        key: 'reconMonitor.registrationAlertsEnabled',
        type: 'boolean',
        env: 'RECON_REGISTRATION_ALERTS_ENABLED',
        fallback: cfg => cfg.reconMonitor?.registrationAlertsEnabled !== false,
        label: 'Registration alerts',
        help: 'On by default, and only effective while the RDAP surface source is on. Alerts when an owned domain\'s nameservers change after the first observation, and when its expiry is within the warning window.',
    },
    {
        key: 'reconMonitor.expiryWarnDays',
        type: 'number',
        env: 'RECON_EXPIRY_WARN_DAYS',
        fallback: cfg => cfg.reconMonitor?.expiryWarnDays ?? 30,
        label: 'Domain expiry warning (days)',
        help: 'How many days before a domain\'s registration expires to alert, once. Read from RDAP, so only effective while that surface source is on.',
    },
    {
        key: 'reconMonitor.maxQueriesPerRun',
        type: 'number',
        env: 'RECON_MAX_QUERIES_PER_RUN',
        fallback: cfg => cfg.reconMonitor?.maxQueriesPerRun ?? 200,
        label: 'Recon scan query budget',
        help: 'The most provider queries one scan runs. Work units (template × domain or opted-in term) are walked least-recently-scanned first, so the budget rotates coverage across runs.',
    },
    {
        key: 'reconMonitor.notifyMinSeverity',
        type: 'string',
        env: 'RECON_NOTIFY_MIN_SEVERITY',
        fallback: cfg => cfg.reconMonitor?.notifyMinSeverity ?? 'HIGH',
        label: 'Recon alert threshold',
        help: 'The lowest severity a newly found exposure must reach to raise an alert. Re-sightings never alert.',
    },
    {
        key: 'aiAssessment.enabled',
        type: 'boolean',
        env: 'AI_ASSESSMENT_ENABLED',
        fallback: cfg => cfg.aiAssessment?.enabled !== false,
        label: 'AI assessment of breach and recon hits',
        help: 'On by default; does nothing until a model is configured. Each new breach incident and recon finding gets a model summary and risk opinion, shown beside the rule severity and added to its alert. Never changes severity or who is alerted.',
    },
    {
        key: 'aiAssessment.timeoutSeconds',
        type: 'number',
        env: 'AI_ASSESSMENT_TIMEOUT_SECONDS',
        fallback: cfg => cfg.aiAssessment?.timeoutSeconds ?? 20,
        label: 'AI assessment timeout (seconds)',
        help: 'How long one assessment may take before the alert goes out without it.',
    },
    {
        key: 'aiAssessment.maxAlertDelaySeconds',
        type: 'number',
        env: 'AI_ASSESSMENT_MAX_ALERT_DELAY_SECONDS',
        fallback: cfg => cfg.aiAssessment?.maxAlertDelaySeconds ?? 60,
        label: 'Longest an alert waits for its assessment (seconds)',
        help: 'When assessments queue up behind a burst of hits, an alert older than this is sent without waiting; its assessment is added to the console afterwards.',
    },
];

const BY_KEY = new Map(WRITABLE_SETTINGS.map(setting => [setting.key, setting]));

/**
 * Credentials the console must be able to *check* but never read or write.
 * Exposed as booleans so an operator can tell a missing token from a wrong one
 * without the value ever crossing the wire.
 */
const SECRET_ENV_VARS = [
    { key: 'slack.webhookUrl', env: 'SLACK_WEBHOOK_URL', label: 'Slack webhook URL' },
    { key: 'slack.signingSecret', env: 'SLACK_SIGNING_SECRET', label: 'Slack signing secret' },
    { key: 'opencve.token', env: 'OPENCVE_API_TOKEN', label: 'OpenCVE API token' },
    // Fallback only: each organization normally carries its own token, stored
    // encrypted in the database and managed from the Organizations page.
    { key: 'github.token', env: 'GITHUB_TOKEN', label: 'GitHub token (fallback)' },
    // SMTP is deliberately absent: email delivery is configured in its own
    // section, and listing SMTP_HOST here as "MISSING" would read as broken
    // email when the provider is configured in the database instead.
    { key: 'api.key', env: 'API_KEY', label: 'API key' },
];

function coerce(type, raw) {
    if (type === 'boolean') {
        if (typeof raw === 'boolean') return raw;
        return String(raw).toLowerCase() === 'true';
    }
    if (type === 'number') {
        const parsed = Number(raw);
        if (Number.isNaN(parsed)) throw new Error(`Expected a number, got "${raw}"`);
        return parsed;
    }
    return String(raw);
}

/**
 * The overrides table, held in memory.
 *
 * These are read on paths that run per request and per scheduled job, and they
 * change when a human clicks Save. A round trip each time would be the wrong
 * trade — but the cache is shared with nobody, and the worker process writes to
 * the same table, so it also expires: a change made in one process is picked up
 * by the other within TTL_MS rather than at the next restart.
 */
let overrides = null;
let loadedAt = 0;
const TTL_MS = 30_000;

async function loadOverrides() {
    const fresh = overrides !== null && Date.now() - loadedAt < TTL_MS;
    if (fresh) return overrides;

    try {
        const rows = await queryAll('SELECT key, value FROM settings');
        overrides = new Map(rows.map(row => [row.key, JSON.parse(row.value)]));
        loadedAt = Date.now();
    } catch (err) {
        // An unmigrated database must degrade to config.json rather than take
        // the service down.
        logger.warn({ err }, 'Failed to read setting overrides, falling back to config');
        overrides = new Map();
        loadedAt = Date.now();
    }

    return overrides;
}

/** Drop the cache so the next read goes to the database. */
export function invalidateSettings() {
    overrides = null;
}

/**
 * Resolve one setting through the full precedence chain.
 * @param {string} key
 * @returns {Promise<unknown>}
 */
export async function getSetting(key) {
    const descriptor = BY_KEY.get(key);
    if (!descriptor) throw new Error(`Unknown setting: ${key}`);

    if (descriptor.env && process.env[descriptor.env] !== undefined) {
        return coerce(descriptor.type, process.env[descriptor.env]);
    }

    const override = (await loadOverrides()).get(key);
    if (override !== undefined) return coerce(descriptor.type, override);

    return descriptor.fallback(config);
}

/**
 * Whether an environment variable is pinning this setting, in which case a
 * database write would be stored but never take effect.
 * @param {string} key
 */
export function isEnvLocked(key) {
    const descriptor = BY_KEY.get(key);
    return Boolean(descriptor?.env && process.env[descriptor.env] !== undefined);
}

/**
 * Persist an override.
 * @param {string} key
 * @param {unknown} value
 * @param {string} changedBy
 */
export async function setSetting(key, value, changedBy) {
    const descriptor = BY_KEY.get(key);
    if (!descriptor) throw new Error(`Setting is not writable: ${key}`);

    const coerced = coerce(descriptor.type, value);

    await query(
        `INSERT INTO settings (key, value, updated_at, updated_by)
         VALUES (@key, @value, now(), @changedBy)
         ON CONFLICT (key) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`,
        { key, value: JSON.stringify(coerced), changedBy: changedBy ?? null }
    );

    invalidateSettings();
    logger.info({ key, changedBy }, 'Setting updated');
    return coerced;
}

/** Remove an override so the value falls back to config.json. */
export async function clearSetting(key) {
    if (!BY_KEY.has(key)) throw new Error(`Setting is not writable: ${key}`);
    await query('DELETE FROM settings WHERE key = @key', { key });
    invalidateSettings();
    logger.info({ key }, 'Setting override cleared');
}

/**
 * Everything the console needs to render the settings page: current values,
 * where each one came from, and which credentials are present.
 */
export async function describeSettings() {
    let stored = new Map();
    try {
        const rows = await queryAll('SELECT key, updated_at, updated_by FROM settings');
        stored = new Map(rows.map(row => [row.key, row]));
    } catch (err) {
        logger.warn({ err }, 'Failed to list setting overrides');
    }

    const settings = await Promise.all(WRITABLE_SETTINGS.map(async descriptor => {
        const envLocked = Boolean(descriptor.env && process.env[descriptor.env] !== undefined);
        const override = stored.get(descriptor.key);

        return {
            key: descriptor.key,
            label: descriptor.label,
            help: descriptor.help ?? null,
            type: descriptor.type,
            value: await getSetting(descriptor.key),
            // eslint-disable-next-line no-nested-ternary
            source: envLocked ? 'env' : override ? 'database' : 'config',
            // An env-pinned setting cannot be changed from the console; saying
            // so up front beats a write that silently has no effect.
            editable: !envLocked,
            envVar: descriptor.env ?? null,
            updatedAt: override?.updated_at ?? null,
            updatedBy: override?.updated_by ?? null,
        };
    }));

    const credentials = SECRET_ENV_VARS.map(({ key, env, label }) => ({
        key,
        label,
        envVar: env,
        configured: Boolean(process.env[env]),
    }));

    return { settings, credentials };
}
