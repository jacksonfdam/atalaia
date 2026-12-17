import express from 'express';
import { requireBreachEnabled } from './breachRoutes.js';
import { CATALOG_CATEGORIES, CATALOG_SOURCE } from '../../infrastructure/darkweb/deepdarkCatalog.js';
import { listEntries, categoryState } from '../../infrastructure/darkweb/catalogStore.js';
import { enqueue, queueState } from '../../infrastructure/queue/boss.js';
import { QUEUES } from '../../infrastructure/queue/jobs.js';

/**
 * Dark-web REST surface.
 *
 * The catalog is part of the Breach Monitor (its sources read it), so it sits
 * behind the same flag. It lists deepdarkCTI's rows as Atalaia last read them,
 * with where they came from and under which licence: the lists are read at
 * runtime, never redistributed.
 */

const SOURCE = { url: CATALOG_SOURCE, license: 'GPL-3.0', note: 'Read at runtime from GitHub; not copied into Atalaia.' };
const KNOWN = new Set(CATALOG_CATEGORIES.map(c => c.category));

export function createDarkwebRoutes() {
    const router = express.Router();
    const catalog = express.Router();
    catalog.use(requireBreachEnabled);

    catalog.get('/', async (req, res) => {
        const { category, status } = req.query;
        if (category && !KNOWN.has(category)) return res.status(400).json({ error: `Unknown category: ${category}` });
        if (status && !['ONLINE', 'OFFLINE', 'UNKNOWN'].includes(status)) return res.status(400).json({ error: `Unknown status: ${status}` });
        const entries = await listEntries({ category: category || null, status: status || null });
        res.json({
            source: SOURCE,
            categories: CATALOG_CATEGORIES.map(({ category: name, use }) => ({ category: name, use })),
            entries,
        });
    });

    catalog.get('/state', async (_req, res) => {
        res.json({ states: await categoryState() });
    });

    catalog.get('/refresh', async (_req, res) => {
        res.json(await queueState(QUEUES.DARKWEB_CATALOG_REFRESH));
    });

    catalog.post('/refresh', async (_req, res) => {
        const { accepted, jobId } = await enqueue(QUEUES.DARKWEB_CATALOG_REFRESH);
        if (!accepted) {
            return res.status(409).json({
                error: 'A catalog refresh is already running',
                ...(await queueState(QUEUES.DARKWEB_CATALOG_REFRESH)),
            });
        }
        res.status(202).json({ accepted: true, jobId });
    });

    router.use('/catalog', catalog);
    return router;
}
