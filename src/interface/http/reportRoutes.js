import express from 'express';
import { buildReport } from '../../application/buildReport.js';
import { buildDependencyReport } from '../../application/dependencyReport.js';
import { subscriptionsByRepositoryUrl } from '../../application/notifySubscribers.js';
import { QUEUES, SCHEDULES, resolveCron } from '../../infrastructure/queue/jobs.js';
import { getSetting } from '../../infrastructure/settings.js';
import { resolveEmailConfig } from '../../infrastructure/notifiers/emailConfig.js';
import { resolveTelegramConfig } from '../../infrastructure/notifiers/telegramConfig.js';

/**
 * How the weekly report goes out: the cron the worker registers it with, and
 * which of its three channels are ready. Said by the API so the console states
 * the real schedule, not the default.
 */
async function weeklyDelivery() {
    const schedule = SCHEDULES.find(s => s.queue === QUEUES.REPORT_WEEKLY);
    const [cron, email, telegram, subscriptions] = await Promise.all([
        resolveCron(schedule, getSetting),
        resolveEmailConfig().catch(() => ({ ready: false })),
        resolveTelegramConfig().catch(() => ({ ready: false })),
        subscriptionsByRepositoryUrl().catch(() => new Map()),
    ]);
    return {
        cron,
        email: Boolean(email.ready),
        telegram: Boolean(telegram.ready),
        subscribedRepositories: subscriptions.size,
    };
}

export function createReportRoutes(cache) {
    const router = express.Router();

    // GET /reports/weekly — the digest, exactly as the email sends it.
    //
    // The console renders this payload, so what is on screen and what lands in
    // an inbox cannot drift apart.
    router.get('/weekly', async (req, res) => {
        const windowDays = parseInt(req.query.windowDays, 10);

        const [report, delivery] = await Promise.all([
            buildReport(cache, { windowDays: Number.isNaN(windowDays) ? undefined : windowDays }),
            weeklyDelivery(),
        ]);

        if (!report) {
            return res.json({
                report: null,
                delivery,
                reason: 'Nothing open, nothing new and nothing behind this period',
            });
        }

        res.json({ report, delivery });
    });

    // GET /reports/dependencies — what the fleet is built with, and how far
    // behind it is. ?repositoryId=7 scopes it to one repository, which is what
    // that repository's own page asks for: one definition, two places to read it.
    router.get('/dependencies', async (req, res) => {
        const raw = req.query.repositoryId;

        let repositoryId = null;
        if (raw !== undefined && raw !== '') {
            repositoryId = Number(raw);
            if (!Number.isInteger(repositoryId) || repositoryId < 1) {
                return res.status(400).json({ error: 'repositoryId must be a positive integer' });
            }
        }

        const report = await buildDependencyReport({ repositoryId });
        if (!report) return res.status(404).json({ error: 'Repository not found' });

        res.json({ report });
    });

    return router;
}
