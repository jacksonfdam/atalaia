import express from 'express';
import { requireBreachEnabled } from './breachRoutes.js';
import { CATALOG_CATEGORIES, CATALOG_SOURCE } from '../../infrastructure/darkweb/deepdarkCatalog.js';
import { listEntries, categoryState } from '../../infrastructure/darkweb/catalogStore.js';
import { enqueue, queueState } from '../../infrastructure/queue/boss.js';
import { QUEUES } from '../../infrastructure/queue/jobs.js';
import * as investigations from '../../infrastructure/darkweb/investigationStore.js';
import { INVESTIGATION_PRESETS, presetById } from '../../application/investigationPresets.js';
import { answerInvestigationFollowup } from '../../application/answerInvestigationFollowup.js';
import { createLLMAdapter } from '../../infrastructure/llm/llmAdapter.js';
import { resolveLlmConfig } from '../../infrastructure/llm/llmConfig.js';
import { getSetting } from '../../infrastructure/settings.js';
import { torConfigured, torFetchText } from '../../infrastructure/tor/torHttp.js';
import { isAbuseMaterial } from '../../infrastructure/darkweb/searchOnion.js';
import { maskSnippet } from '../../infrastructure/darkweb/snippet.js';
import logger from '../../infrastructure/logger.js';

/**
 * Dark-web REST surface.
 *
 * The catalog is part of the Breach Monitor (its sources read it), so it sits
 * behind the same flag. It lists deepdarkCTI's rows as Atalaia last read them,
 * with where they came from and under which licence: the lists are read at
 * runtime, never redistributed.
 */

const MAX_QUERY = 500;
const MAX_INSTRUCTIONS = 2000;
const MAX_QUESTION = 1000;
const PREVIEW_MAX = 2000;
const PREVIEW_TITLE_MAX = 200;
const PREVIEW_URL_MAX = 500;

/**
 * Investigations are hidden, not refused, while off: a 404 says nothing about
 * a feature the operator has not turned on.
 */
async function requireInvestigationsEnabled(_req, res, next) {
    try {
        if (await getSetting('darkweb.investigationsEnabled')) return next();
    } catch (err) {
        logger.warn({ err }, 'Failed to read the investigations flag');
    }
    return res.status(404).json({ error: 'Not found' });
}

/** Who asked, as the other routes record it: the caller's `changedBy`, else 'api'. */
function actor(req) {
    const who = req.body?.changedBy;
    return typeof who === 'string' && who.trim() ? who.trim().slice(0, 200) : 'api';
}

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

    const inv = express.Router();
    inv.use(requireInvestigationsEnabled);

    inv.get('/', async (req, res) => {
        res.json({ investigations: await investigations.list({ limit: req.query.limit }) });
    });

    inv.post('/', async (req, res) => {
        const { query, preset = 'threat_intel', customInstructions = null } = req.body ?? {};
        const text = typeof query === 'string' ? query.trim() : '';
        if (!text) return res.status(400).json({ error: 'query is required' });
        if (text.length > MAX_QUERY) return res.status(400).json({ error: `query is longer than ${MAX_QUERY} characters` });
        if (!presetById(preset)) return res.status(400).json({ error: `Unknown preset: ${preset}`, presets: INVESTIGATION_PRESETS.map(p => p.id) });
        if (customInstructions !== null && (typeof customInstructions !== 'string' || customInstructions.length > MAX_INSTRUCTIONS)) {
            return res.status(400).json({ error: `customInstructions must be text of at most ${MAX_INSTRUCTIONS} characters` });
        }

        const row = await investigations.create({ query: text, preset, customInstructions: customInstructions?.trim() || null, createdBy: actor(req) });
        const { jobId } = await enqueue(QUEUES.DARKWEB_INVESTIGATE, { id: row.id });
        res.status(202).json({ id: Number(row.id), jobId, status: row.status });
    });

    inv.get('/:id', async (req, res) => {
        const row = await investigations.get(req.params.id);
        if (!row) return res.status(404).json({ error: 'Investigation not found' });
        res.json({ investigation: row });
    });

    inv.delete('/:id', async (req, res) => {
        if (!(await investigations.softDelete(req.params.id))) return res.status(404).json({ error: 'Investigation not found' });
        res.status(204).end();
    });

    inv.post('/:id/followup', async (req, res) => {
        const row = await investigations.get(req.params.id);
        if (!row) return res.status(404).json({ error: 'Investigation not found' });
        if (row.status !== 'ok' || !row.report_md) return res.status(409).json({ error: 'Follow-up questions need a finished report', status: row.status });
        const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
        if (!question || question.length > MAX_QUESTION) return res.status(400).json({ error: `question is required, at most ${MAX_QUESTION} characters` });
        const config = await resolveLlmConfig();
        if (!config.ready) return res.status(409).json({ error: 'No model configured: follow-up questions need one' });

        try {
            const out = await answerInvestigationFollowup(row, question, { llm: await createLLMAdapter() });
            res.json({ question: out.question, answer: out.answer, followups: out.investigation.followups });
        } catch (err) {
            res.status(502).json({ error: err.message });
        }
    });

    /**
     * One result's text, fetched over Tor now, shown once, never stored. Only
     * an address this investigation already found, matched exactly: anything
     * else is a 404, so this is never a general way to reach onion pages.
     */
    inv.post('/:id/preview', async (req, res) => {
        if (!(await getSetting('darkweb.previewEnabled'))) return res.status(404).json({ error: 'Not found' });
        const row = await investigations.get(req.params.id);
        const url = req.body?.url;
        if (!row || typeof url !== 'string' || !(row.results ?? []).some(r => r.url === url)) {
            return res.status(404).json({ error: 'Not one of this investigation\'s results' });
        }
        if (!torConfigured()) return res.status(409).json({ error: 'Tor is not configured: previews are read over Tor' });

        let page;
        try {
            page = await torFetchText(url);
        } catch (err) {
            return res.status(502).json({ error: err.message });
        }
        logger.info({ investigation: Number(row.id), host: new URL(url).hostname }, 'Investigation result previewed');
        if (isAbuseMaterial({ title: page.title, url: page.finalUrl, snippet: page.text })) return res.status(422).json({ withheld: true });
        res.json({
            title: maskSnippet(page.title, PREVIEW_TITLE_MAX),
            text: maskSnippet(page.text, PREVIEW_MAX),
            // A redirect can carry an email or a token in its query string.
            finalUrl: maskSnippet(page.finalUrl, PREVIEW_URL_MAX),
        });
    });

    router.use('/investigations', inv);
    router.get('/presets', requireInvestigationsEnabled, (_req, res) => {
        res.json({ presets: INVESTIGATION_PRESETS.map(({ id, label, description, sections }) => ({ id, label, description, sections })) });
    });
    return router;
}
