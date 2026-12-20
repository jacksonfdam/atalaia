/**
 * The one list of queues.
 *
 * Same reason feedRegistry.js is the one list of feeds: the API enqueues, the
 * worker consumes and the scheduler fires, and a queue that exists in one of
 * those places but not the others fails silently.
 *
 * The policy column is where the old in-memory `409` guard went. pg-boss
 * enforces it in the database, so it survives a restart and holds across two
 * containers — neither of which the module-level `let currentRun` could do.
 *
 *   exclusive — one job queued or active at a time. Sending a second returns
 *               null instead of an id, which is what the routes answer 409 to.
 *   singleton — one *active* at a time, others wait their turn.
 *   standard  — no constraint.
 */

export const QUEUES = {
    /** Fetch every enabled feed, filter, dedupe, notify. */
    MONITOR_CYCLE: 'monitor.cycle',
    /** Walk the fleet, enqueuing one repo.scan per enabled repository. */
    REPO_SCAN_ALL: 'repo.scanAll',
    /** Scan one repository's manifests. */
    REPO_SCAN: 'repo.scan',
    /** Ask each registry for the latest published version, per repository. */
    DEPS_VERSIONS: 'deps.versions',
    /** Write the model's text for a selection of vulnerabilities. */
    VULN_EXPLAIN: 'vuln.explain',
    /** The Monday digest. */
    REPORT_WEEKLY: 'report.weekly',
    /** Ask GitHub for the version ranges of CVEs that name something the fleet runs. */
    ADVISORY_ENRICH: 'advisory.enrich',
    /** Delete spent challenges and long-dead sessions. */
    AUTH_SWEEP: 'auth.sweep',
    /** Query the enabled breach vendors for the monitored assets, match, raise incidents. */
    BREACH_COLLECT: 'breach.collect',
    /** Run catalog dorks against the configured search providers for the monitored domains. */
    RECON_SCAN: 'recon.scan',
    /** Read the owned domains' attack surface from the passive sources and record what changed. */
    RECON_SURFACE: 'recon.surface',
    /** Run the takeover and mail-security checks on the owned domains and apply what they found. */
    RECON_CHECKS: 'recon.checks',
    /** Write the model's assessment of one new breach incident or recon finding, then send its alert. */
    INTEL_ASSESS_AND_NOTIFY: 'intel.assessAndNotify',
    /** Re-read the deepdarkCTI category files into the dark-web catalog. */
    DARKWEB_CATALOG_REFRESH: 'darkweb.catalog.refresh',
    /** Run one dark-web investigation: search, read, report. */
    DARKWEB_INVESTIGATE: 'darkweb.investigate',
};

/**
 * @typedef {object} QueueDefinition
 * @property {string} name
 * @property {'exclusive'|'singleton'|'standard'} policy
 * @property {number} retryLimit
 * @property {number} retryDelay      Seconds before a retry
 * @property {number} expireInSeconds A job still active after this is retried
 * @property {string} why             Why this policy, for whoever changes it next
 */

/** @type {QueueDefinition[]} */
export const QUEUE_DEFINITIONS = [
    {
        name: QUEUES.MONITOR_CYCLE,
        policy: 'exclusive',
        retryLimit: 2,
        retryDelay: 60,
        expireInSeconds: 900,
        why: 'Two concurrent cycles would double every outbound request for no benefit.',
    },
    {
        name: QUEUES.REPO_SCAN_ALL,
        policy: 'exclusive',
        retryLimit: 0,
        retryDelay: 0,
        // Sized for the sweep it actually is: several hundred repositories, ten
        // at a time, is minutes. It was an hour when the sweep was sequential,
        // and that hour was how long an exclusive queue stayed blocked after a
        // worker was killed mid-sweep — pg-boss only reclaims an abandoned
        // active job when its window passes.
        expireInSeconds: 1800,
        why: 'One sweep at a time: two would walk the same organizations and scan everything twice.',
    },
    {
        name: QUEUES.REPO_SCAN,
        policy: 'standard',
        retryLimit: 2,
        retryDelay: 30,
        expireInSeconds: 600,
        why: 'How many run at once is the worker\'s concurrency (SCAN_CONCURRENCY), not the queue\'s: the jobs must be allowed to queue up.',
    },
    {
        name: QUEUES.DEPS_VERSIONS,
        policy: 'exclusive',
        retryLimit: 1,
        retryDelay: 60,
        expireInSeconds: 1800,
        why: 'Per repository, via singletonKey: two checks of the same repository would ask every registry twice.',
    },
    {
        name: QUEUES.VULN_EXPLAIN,
        policy: 'singleton',
        retryLimit: 0,
        retryDelay: 0,
        // Sized to the work, not to the worst model imaginable: two hundred
        // CVEs — the cap — at four seconds each is fifteen minutes.
        //
        // Generosity here is not free. This window is how long a batch blocks
        // the queue after the worker running it is killed: pg-boss cannot tell
        // a dead worker from a slow one, and a singleton holds the next job in
        // `created` until it passes. An hour of that was found by rebuilding
        // the containers mid-batch. DELETE the endpoint to clear it.
        expireInSeconds: 900,
        why: 'Singleton rather than exclusive: a second selection must be allowed to queue behind the first instead of being refused, because a batch acknowledgement enqueues its guides and the operator did not ask for a queue lesson. One at a time still, so two batches cannot double up on the model. No retry: a failed CVE is recorded per CVE, and replaying the batch would rewrite everything that already succeeded.',
    },
    {
        name: QUEUES.REPORT_WEEKLY,
        policy: 'exclusive',
        retryLimit: 3,
        retryDelay: 300,
        expireInSeconds: 600,
        why: 'One digest per run. Retries are generous because SMTP fails transiently and a missed digest is a week late.',
    },
    {
        name: QUEUES.ADVISORY_ENRICH,
        policy: 'exclusive',
        retryLimit: 1,
        retryDelay: 600,
        expireInSeconds: 900,
        why: 'One pass at a time: two would ask GitHub about the same CVEs and spend the rate limit twice. Retried once, late, because the usual failure is that rate limit.',
    },
    {
        name: QUEUES.INTEL_ASSESS_AND_NOTIFY,
        policy: 'singleton',
        retryLimit: 2,
        retryDelay: 10,
        // One model call plus one alert, bounded by aiAssessment.timeoutSeconds.
        // Kept short because a singleton holds the next job while an expired
        // one is still counted active (see VULN_EXPLAIN).
        expireInSeconds: 300,
        why: 'Singleton: one model call at a time, the same reason as vuln.explain — a local Ollama cannot take parallel calls and a hosted model rate-limits. Jobs queue rather than being refused; jobs that alert carry a higher priority than console-only ones, and a job older than aiAssessment.maxAlertDelaySeconds alerts at once and defers its assessment to a low-priority job. Retried twice, soon: a failure before the alert (a database blip) would otherwise lose it, and notified_at makes a replay after the alert send nothing.',
    },
    {
        name: QUEUES.AUTH_SWEEP,
        policy: 'exclusive',
        retryLimit: 0,
        retryDelay: 0,
        expireInSeconds: 120,
        why: 'Two DELETEs racing over the same rows achieve nothing the first one did not. A missed run costs storage and nothing else — expiry is enforced in the query, not by the sweep.',
    },
    {
        name: QUEUES.BREACH_COLLECT,
        policy: 'exclusive',
        retryLimit: 1,
        retryDelay: 300,
        expireInSeconds: 900,
        why: 'One collection at a time: two would query every vendor for the same assets and spend the (metered) API quota twice. Retried once, late, because the usual failure is a vendor rate limit.',
    },
    {
        name: QUEUES.RECON_SCAN,
        policy: 'exclusive',
        retryLimit: 1,
        retryDelay: 300,
        expireInSeconds: 900,
        why: 'One scan at a time: two would query every provider for the same domains and spend the metered search quota twice. Retried once, late, because the usual failure is a provider rate limit.',
    },
    {
        name: QUEUES.RECON_SURFACE,
        policy: 'exclusive',
        retryLimit: 1,
        retryDelay: 600,
        expireInSeconds: 1800,
        why: 'One collection at a time: two runs would each reconcile the same domains and write each change twice. Retried once, late, because the usual failure is a slow or rate-limiting source (crt.sh). Long expiry: a large domain on crt.sh alone can take a minute.',
    },
    {
        name: QUEUES.RECON_CHECKS,
        policy: 'exclusive',
        retryLimit: 1,
        retryDelay: 600,
        expireInSeconds: 1800,
        why: 'One run at a time: two would each apply the same results and could alert twice. Retried once, late, because the usual failure is a resolver having a bad moment. Long expiry: a domain with many subdomains is checked host by host.',
    },
    {
        name: QUEUES.DARKWEB_CATALOG_REFRESH,
        policy: 'exclusive',
        retryLimit: 1,
        retryDelay: 600,
        expireInSeconds: 600,
        why: 'One refresh at a time: two would read the same twenty files and race to replace the same rows. Retried once, late, because the usual failure is GitHub being briefly unreachable.',
    },
    {
        name: QUEUES.DARKWEB_INVESTIGATE,
        policy: 'singleton',
        retryLimit: 0,
        retryDelay: 0,
        // Sixteen engines over Tor, up to ten pages, and three model calls.
        expireInSeconds: 1800,
        why: 'Singleton: one investigation at a time, so Tor circuits and the model are not shared between runs; the rest wait in the queue rather than being refused. Never retried: a rerun would search and spend the model again for a result the operator can simply start anew.',
    },
];

/**
 * Schedules, in the database rather than in a node-cron call: two API containers
 * would each have fired their own copy of every cron, and a restart forgot them.
 *
 * `cron` here is the *fallback*; the operator's value comes from the settings
 * table and is read when the worker registers these.
 */
export const SCHEDULES = [
    { queue: QUEUES.MONITOR_CYCLE, setting: 'cronSchedule', fallback: '0 * * * *' },
    { queue: QUEUES.REPO_SCAN_ALL, setting: 'repositories.scanCron', fallback: '0 3 * * *', enabledSetting: 'repositories.autoScan' },
    { queue: QUEUES.REPORT_WEEKLY, env: 'WEEKLY_REPORT_CRON', fallback: '0 9 * * 1' },
    { queue: QUEUES.ADVISORY_ENRICH, env: 'ADVISORY_ENRICH_CRON', fallback: '30 4 * * *' },
    { queue: QUEUES.AUTH_SWEEP, env: 'AUTH_SWEEP_CRON', fallback: '17 * * * *' },
    {
        queue: QUEUES.BREACH_COLLECT,
        setting: 'breachMonitor.collectCron',
        fallback: '0 */6 * * *',
        enabledSetting: 'breachMonitor.enabled',
    },
    {
        queue: QUEUES.RECON_SCAN,
        setting: 'reconMonitor.scanCron',
        fallback: '0 */12 * * *',
        enabledSetting: 'reconMonitor.scanEnabled',
    },
    {
        queue: QUEUES.RECON_SURFACE,
        setting: 'reconMonitor.surfaceCron',
        fallback: '0 4 * * *',
        enabledSetting: 'reconMonitor.surfaceEnabled',
    },
    {
        queue: QUEUES.RECON_CHECKS,
        setting: 'reconMonitor.checksCron',
        fallback: '30 4 * * *',
        enabledSetting: 'reconMonitor.checksEnabled',
    },
    {
        queue: QUEUES.DARKWEB_CATALOG_REFRESH,
        env: 'DARKWEB_CATALOG_CRON',
        fallback: '0 5 * * *',
        enabledSetting: 'breachMonitor.enabled',
    },
];

/**
 * The cron a schedule runs on: the operator's setting or environment value,
 * else the fallback. The one rule the worker registers with and the API
 * reports, so the console never states a schedule the worker is not using.
 * @param {{ setting?: string, env?: string, fallback: string }} schedule
 * @param {(key: string) => Promise<unknown>} getSetting
 * @returns {Promise<string>}
 */
export async function resolveCron(schedule, getSetting) {
    const cron = schedule.setting ? await getSetting(schedule.setting) : process.env[schedule.env];
    return (typeof cron === 'string' && cron.trim()) || schedule.fallback;
}
