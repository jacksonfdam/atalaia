import logger from '../logger.js';
import { getBoss, writeProgress, enqueue } from './boss.js';
import { QUEUES, SCHEDULES, resolveCron } from './jobs.js';
import { getSetting } from '../settings.js';
import monitorVulns from '../../application/monitorVulns.js';
import { scanAllRepositories } from '../../application/scanAllRepositories.js';
import { scanRepository } from '../../application/scanRepository.js';
import { checkDependencyVersions } from '../../application/checkDependencyVersions.js';
import { enrichAdvisoryRanges } from '../../application/enrichAdvisoryRanges.js';
import { buildReport } from '../../application/buildReport.js';
import { generateExplanations } from '../../application/generateExplanations.js';
import { sendWeeklyEmail } from '../notifiers/emailNotifier.js';
import { sendTelegramDigest } from '../notifiers/telegramDigest.js';
import { getAll, get, update } from '../cache/postgresCache.js';
import { sendSubscriberDigests } from '../../application/notifySubscribers.js';
import { getRepository } from '../cache/repositoryStore.js';
import { providerForOrg } from '../../application/manageOrganization.js';
import { sweepChallenges } from '../auth/challengeStore.js';
import { sweepSessions } from '../auth/sessionStore.js';
import { collectBreachData } from '../../application/collectBreachData.js';
import { runSurfaceScan } from '../../application/runSurfaceScan.js';
import { runReconChecks } from '../../application/runReconChecks.js';
import { runReconScan } from '../../application/runReconScan.js';
import { assessAndNotify } from '../../application/assessAndNotify.js';
import { refreshDarkwebCatalog } from '../../application/refreshDarkwebCatalog.js';
import { runInvestigation } from '../../application/runInvestigation.js';

/**
 * Who does the work.
 *
 * The handlers are thin on purpose: every one of them is a use case that already
 * existed and was previously called from a route or from node-cron. What changed
 * is who calls it, and that "in flight", "how far along" and "how did it end"
 * are now recorded in the database instead of in a variable that a restart wiped.
 */

/** Fold one event from the scan into the progress snapshot. */
function applyEvent(progress, event) {
    switch (event.type) {
        case 'organizations':
            progress.organizations.total = event.total;
            break;

        case 'organization-start':
            progress.organizations.current = event.org;
            break;

        case 'organization-done':
            progress.organizations.done += 1;
            progress.organizations.current = null;
            break;

        case 'repositories':
            // Discovered per organization, so the total grows as the scan walks
            // them rather than being known up front.
            progress.repositories.total += event.total;
            progress.repositories.concurrency = event.concurrency ?? 1;
            break;

        case 'repository-start':
            // With several in flight this is the most recent one to start, not
            // the only one running — hence inFlight, which is what stops the
            // tail of a sweep looking stuck: `done` stops moving while the last
            // few large repositories are still being read.
            progress.repositories.current = event.repository;
            progress.repositories.inFlight = (progress.repositories.inFlight ?? 0) + 1;
            break;

        case 'repository-done':
            progress.repositories.done += 1;
            progress.repositories.inFlight = Math.max(0, (progress.repositories.inFlight ?? 1) - 1);
            progress.dependencies += event.dependencies ?? 0;
            break;

        case 'error':
            progress.errors.push(event.message);
            break;

        default:
            break;
    }
}

/**
 * How many repositories are scanned at once — the same knob the fleet sweep
 * reads, so raising it in one place does not leave the other serial.
 */
const SCAN_CONCURRENCY = Math.max(1, parseInt(process.env.SCAN_CONCURRENCY, 10) || 10);

/** pg-boss hands the handler an array; every queue here takes one job at a time. */
const one = handler => async ([job]) => handler(job);

export async function registerWorkers() {
    const boss = await getBoss();

    await boss.work(
        QUEUES.MONITOR_CYCLE,
        { batchSize: 1 },
        one(async job => {
            logger.info({ jobId: job.id }, 'Monitoring cycle started');
            await monitorVulns();

            // New CVEs may name something the fleet runs and arrive without a
            // version range; ask for those while the cycle's results are fresh.
            await enqueue(QUEUES.ADVISORY_ENRICH);
        })
    );

    // The fleet sweep stays one job rather than fanning out a job per
    // repository, because it is not only a scan: it walks each organization,
    // imports repositories that appeared, and soft-deletes the ones that are
    // gone from the provider. Splitting the scanning out would leave the
    // discovery with nowhere to live. It reports progress row by row, so what a
    // fan-out was for — seeing where it is — still works.
    await boss.work(
        QUEUES.REPO_SCAN_ALL,
        { batchSize: 1 },
        one(async job => {
            const progress = {
                organizations: { total: 0, done: 0, current: null },
                repositories: { total: 0, done: 0, current: null, inFlight: 0 },
                dependencies: 0,
                errors: [],
            };

            const result = await scanAllRepositories({
                skipVendorLookup: job.data?.skipVendorLookup ?? false,
                concurrency: job.data?.concurrency,
                onProgress: async event => {
                    applyEvent(progress, event);
                    await writeProgress(job.id, QUEUES.REPO_SCAN_ALL, progress);
                },
            });

            logger.info({ jobId: job.id, ...result }, 'Fleet scan complete');

            // A sweep can introduce dependencies that match CVEs without ranges.
            await enqueue(QUEUES.ADVISORY_ENRICH);
            return result;
        })
    );

    // One-off scans, queued from the console or the CLI. They run as many at a
    // time as a fleet sweep does, from the same setting: the limit that matters
    // is somebody else's rate limit, and it does not care which queue the work
    // arrived on.
    await boss.work(
        QUEUES.REPO_SCAN,
        { batchSize: 1, teamSize: SCAN_CONCURRENCY, teamConcurrency: SCAN_CONCURRENCY },
        one(async job => {
            const { repositoryId, skipVendorLookup } = job.data;

            // The provider is built per job rather than passed in the payload:
            // a token is not something to write into a queue row.
            const repo = await getRepository(repositoryId);
            if (!repo) throw new Error(`Repository ${repositoryId} not found`);
            const provider = await providerForOrg(repo.org_key);

            const result = await scanRepository(repositoryId, provider, { skipVendorLookup });
            logger.info({ jobId: job.id, repositoryId, ...result }, 'Repository scanned');

            // A scan can introduce a dependency that matches a CVE nobody has
            // ranges for yet.
            await enqueue(QUEUES.ADVISORY_ENRICH);
            return result;
        })
    );

    await boss.work(
        QUEUES.DEPS_VERSIONS,
        { batchSize: 1 },
        one(async job => {
            const { repositoryId, force, maxAgeHours } = job.data;

            return checkDependencyVersions(repositoryId, {
                force,
                maxAgeHours,
                onProgress: progress => writeProgress(job.id, QUEUES.DEPS_VERSIONS, progress),
            });
        })
    );

    // The model's text for a selection, one CVE at a time. The handler reports
    // after every one, because the only useful thing to say about a batch that
    // is a third of the way through is that it is a third of the way through.
    await boss.work(
        QUEUES.VULN_EXPLAIN,
        { batchSize: 1 },
        one(async job => {
            const { cveIds = [], kind, force } = job.data ?? {};

            const result = await generateExplanations({
                cveIds,
                kind,
                force,
                cache: { get, update },
                onProgress: progress => writeProgress(job.id, QUEUES.VULN_EXPLAIN, progress),
            });

            logger.info({ jobId: job.id, ...result, errors: undefined }, 'Batch text generation complete');
            return result;
        })
    );

    await boss.work(
        QUEUES.REPORT_WEEKLY,
        { batchSize: 1 },
        one(async job => {
            const cache = { getAll };
            const report = await buildReport(cache);
            await sendWeeklyEmail(report);

            // Same report, wherever it is read. Each channel decides for itself
            // whether it is configured, so a missing one is not a failed job.
            const telegram = await sendTelegramDigest(report);

            // Then the people who asked about one repository in particular.
            const subscribers = await sendSubscriberDigests(cache);

            logger.info(
                { jobId: job.id, subscribers, telegram: telegram.sent },
                'Weekly report sent'
            );
        })
    );

    // Version ranges for CVEs stored before anyone had them. Not required for a
    // finding to exist — without them it reads "unverified" — so a failed run costs
    // precision, never a finding.
    await boss.work(
        QUEUES.ADVISORY_ENRICH,
        { batchSize: 1 },
        one(async job => {
            const result = await enrichAdvisoryRanges();
            logger.info({ jobId: job.id, ...result }, 'Advisory enrichment finished');
            return result;
        })
    );

    // Housekeeping. Nothing depends on it having run: a challenge past its
    // expiry cannot be claimed and a revoked session cannot authenticate,
    // whether or not the row is still there. This only stops the tables
    // growing forever.
    await boss.work(
        QUEUES.AUTH_SWEEP,
        { batchSize: 1 },
        one(async () => {
            const challenges = await sweepChallenges();
            const sessions = await sweepSessions();

            if (challenges || sessions) {
                logger.info({ challenges, sessions }, 'Swept expired authentication rows');
            }

            return { challenges, sessions };
        })
    );

    // Breach collection: query the enabled vendors for the monitored assets,
    // match, raise incidents. Exclusive, so two never spend the API quota twice.
    await boss.work(
        QUEUES.BREACH_COLLECT,
        { batchSize: 1 },
        one(async job => {
            logger.info({ jobId: job.id }, 'Breach collection started');
            const result = await collectBreachData({
                onProgress: progress => writeProgress(job.id, QUEUES.BREACH_COLLECT, progress),
            });
            logger.info({ jobId: job.id, ...result }, 'Breach collection finished');
            return result;
        })
    );

    // Recon scan: run catalog dorks against the configured search providers for
    // the monitored domains. Exclusive, so two never spend the search quota twice.
    await boss.work(
        QUEUES.RECON_SCAN,
        { batchSize: 1 },
        one(async job => {
            logger.info({ jobId: job.id }, 'Recon scan started');
            const result = await runReconScan({
                onProgress: progress => writeProgress(job.id, QUEUES.RECON_SCAN, progress),
            });
            logger.info({ jobId: job.id, ...result }, 'Recon scan finished');
            return result;
        })
    );

    // Attack surface: passive sources only, opt-in. Exclusive, so two runs never
    // reconcile the same domains at once.
    await boss.work(
        QUEUES.RECON_SURFACE,
        { batchSize: 1 },
        one(async job => {
            logger.info({ jobId: job.id }, 'Surface scan started');
            const result = await runSurfaceScan({
                onProgress: progress => writeProgress(job.id, QUEUES.RECON_SURFACE, progress),
            });
            logger.info({ jobId: job.id, ...result, errors: undefined }, 'Surface scan finished');
            return result;
        })
    );

    // Takeover and mail-security checks. Exclusive: two runs would apply the same results twice.
    await boss.work(
        QUEUES.RECON_CHECKS,
        { batchSize: 1 },
        one(async job => {
            logger.info({ jobId: job.id }, 'Recon checks started');
            const result = await runReconChecks({
                onProgress: progress => writeProgress(job.id, QUEUES.RECON_CHECKS, progress),
            });
            logger.info({ jobId: job.id, ...result, errors: undefined }, 'Recon checks finished');
            return result;
        })
    );

    // Re-read deepdarkCTI into the dark-web catalog. Exclusive: one refresh at a time.
    await boss.work(
        QUEUES.DARKWEB_CATALOG_REFRESH,
        { batchSize: 1 },
        one(async job => {
            const result = await refreshDarkwebCatalog({
                onProgress: progress => writeProgress(job.id, QUEUES.DARKWEB_CATALOG_REFRESH, progress),
            });
            logger.info({ jobId: job.id, categories: result.categories.length }, 'Dark-web catalog refreshed');
            return result;
        })
    );

    // One dark-web investigation. Singleton: they queue rather than overlap.
    await boss.work(
        QUEUES.DARKWEB_INVESTIGATE,
        { batchSize: 1 },
        one(async job => {
            const row = await runInvestigation(job.data.id, {
                onProgress: progress => writeProgress(job.id, QUEUES.DARKWEB_INVESTIGATE, progress),
            });
            logger.info({ jobId: job.id, investigation: job.data.id, status: row?.status }, 'Dark-web investigation finished');
            return { id: job.data.id, status: row?.status };
        })
    );

    // Assess one new breach incident or recon finding, then send its alert.
    // Singleton, so the model sees one call at a time.
    await boss.work(
        QUEUES.INTEL_ASSESS_AND_NOTIFY,
        { batchSize: 1 },
        one(async job => assessAndNotify(job.data))
    );

    logger.info('Workers registered');
}

/**
 * Put the schedules in the database.
 *
 * pg-boss owns the cron, so two containers no longer fire the same cycle twice
 * and a schedule survives a restart. Changing one in the console takes effect
 * when the worker next registers — a restart, which is also when node-cron
 * needed one.
 */
export async function registerSchedules() {
    const boss = await getBoss();

    for (const schedule of SCHEDULES) {
        if (schedule.enabledSetting && !(await getSetting(schedule.enabledSetting))) {
            // Unschedule rather than skip: turning autoScan off in the console
            // has to actually stop the nightly sweep, including one registered
            // by an earlier boot.
            await boss.unschedule(schedule.queue).catch(() => {});
            logger.info({ queue: schedule.queue }, 'Schedule off');
            continue;
        }

        const cron = await resolveCron(schedule, getSetting);

        await boss.schedule(schedule.queue, cron);
        logger.info({ queue: schedule.queue, cron }, 'Scheduled');
    }
}
