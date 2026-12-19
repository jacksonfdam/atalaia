import * as investigationStore from '../infrastructure/darkweb/investigationStore.js';
import { correlateInvestigation } from './correlateInvestigation.js';
import { searchOnion } from '../infrastructure/darkweb/searchOnion.js';
import { torConfigured, torFetchText } from '../infrastructure/tor/torHttp.js';
import { createLLMAdapter, renderPrompt } from '../infrastructure/llm/llmAdapter.js';
import { resolveLlmConfig } from '../infrastructure/llm/llmConfig.js';
import { presetById, untrustedBlock } from './investigationPresets.js';
import logger from '../infrastructure/logger.js';

/**
 * One dark-web investigation, as Robin runs one (apurvsinghgautam/robin, MIT):
 *
 *   refine → search → filter → scrape → summarize → pivots
 *
 * It stops early with a status that says why — the engines did not answer
 * (`engines_unreachable`), they answered with nothing (`no_results`), the model
 * judged nothing relevant (`nothing_relevant`), no chosen page could be read
 * (`nothing_readable`), or there is no model to read with (`no_model`, after the
 * result list is saved). Pages are fetched as text over Tor, held in memory for
 * the summary, and dropped: no column ever holds what was read.
 */

const DEFAULTS = { maxResults: 50, maxScrape: 10, contentChars: 4000 };
const REPORT_TOKENS = 3000;
// Ten pages of 4,000 characters is about 10k tokens in; a hosted model writing
// 3,000 tokens out needs minutes, not the 20 s a short explanation gets.
const LONG_CALL = { timeoutMs: 180_000, contextTokens: 16_384 };
const MISSING_SECTION = '- Nothing in the pages read addressed this.';

/**
 * Without Tor there is nothing to search: Ahmia's clearweb front end refuses
 * automated searches, so asking it would only send the query off-box to fail.
 */
async function noTorSearch() {
    return { results: [], engines: [{ engine: 'Tor', status: 'failed', results: 0, error: 'Tor is not configured: set TOR_SOCKS_URL, or start Atalaia with ./scripts/atalaia.sh up --tor.' }] };
}

/** The model, or null when none is configured. */
async function defaultModel() {
    const config = await resolveLlmConfig();
    if (!config.ready) return { llm: null, model: null };
    return { llm: await createLLMAdapter(), model: `${config.provider}/${config.model}` };
}

const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The refined query, or the original when the model gives nothing usable. */
function refinedFrom(reply, original) {
    const line = oneLine(String(reply ?? '').split(/\r?\n/).find(l => l.trim()) ?? '').replace(/^["'`]+|["'`]+$/g, '');
    if (!line || line.split(' ').length > 8 || /\b(AND|OR|NOT)\b/.test(line)) return original;
    return line;
}

/** Result numbers the model chose, 1-based, in range, unique, at most `limit`. */
function chosenIndices(reply, count, limit) {
    const picked = [];
    for (const match of String(reply ?? '').matchAll(/\d+/g)) {
        const n = Number(match[0]);
        if (n >= 1 && n <= count && !picked.includes(n)) picked.push(n);
        if (picked.length >= limit) break;
    }
    return picked;
}

/** Every preset section present, in the preset's words; a missing one says the pages did not cover it. */
function withAllSections(report, sections) {
    let out = String(report ?? '').trim();
    for (const section of sections) {
        const heading = new RegExp(`^##\\s+${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'mi');
        if (!heading.test(out)) out += `\n\n## ${section}\n${MISSING_SECTION}`;
    }
    return out.trim();
}

function pivotsFrom(reply) {
    const text = String(reply ?? '');
    let list = [];
    try {
        const json = text.slice(text.indexOf('['), text.lastIndexOf(']') + 1);
        list = JSON.parse(json);
    } catch {
        list = text.split(/\r?\n/).map(l => l.replace(/^[-*\d.)\s]+/, ''));
    }
    return [...new Set((Array.isArray(list) ? list : []).map(oneLine).filter(q => q && q.split(' ').length <= 8))].slice(0, 5);
}

/**
 * @param {number|string} id
 * @param {{ llm?: object|null, search?: Function, fetchText?: Function, store?: object, onProgress?: Function,
 *           maxResults?: number, maxScrape?: number, contentChars?: number }} [options]
 *   `llm: null` means no model; leaving it out resolves the configured one.
 * @returns {Promise<object>} The stored investigation row
 */
export async function runInvestigation(id, options = {}) {
    const store = options.store ?? investigationStore;
    const { maxResults, maxScrape, contentChars } = { ...DEFAULTS, ...options };
    const progress = async stage => { if (options.onProgress) await options.onProgress({ stage }); };

    const row = await store.get(id);
    if (!row) throw new Error(`Investigation ${id} not found`);
    const preset = presetById(row.preset) ?? presetById('threat_intel');

    let llm;
    let model;
    if ('llm' in options) {
        llm = options.llm;
        model = llm ? 'injected' : null;
    } else {
        ({ llm, model } = await defaultModel());
    }
    const search = options.search ?? (torConfigured() ? searchOnion : noTorSearch);
    const fetchText = options.fetchText ?? torFetchText;
    const correlate = options.correlate ?? correlateInvestigation;

    const finish = patch => store.update(id, { ...patch, finished_at: new Date() });
    await store.update(id, { status: 'running', started_at: new Date(), model, error: null });

    try {
        // Refine.
        await progress('refine');
        let refined = row.query;
        if (llm) refined = refinedFrom(await llm.complete(renderPrompt('darkwebRefine.txt', { query: row.query })), row.query);
        await store.update(id, { refined_query: refined });

        // Search.
        await progress('search');
        const { results: found, engines } = await search(refined, { maxPerEngine: maxResults });
        const results = found.slice(0, maxResults);
        await store.update(id, { engine_stats: engines, results });

        // Results that name a monitored asset become dark-web incidents, before
        // the model is even asked: matching needs no model. A failure here is
        // logged and never fails the investigation.
        try {
            const correlation = await correlate(id, results);
            if (correlation.matched > 0) logger.info({ investigation: id, ...correlation }, 'Investigation results named monitored assets');
        } catch (err) {
            logger.warn({ investigation: id, err: err.message }, 'Investigation results could not be matched to assets');
        }

        const answered = engines.filter(e => e.status !== 'failed').length;
        if (answered === 0 && engines.some(e => e.status === 'failed')) return finish({ status: 'engines_unreachable' });
        if (results.length === 0) return finish({ status: 'no_results' });
        if (!llm) return finish({ status: 'no_model' });

        // Filter.
        await progress('filter');
        const listing = untrustedBlock('search results', results.map((r, i) => `${i + 1}. ${oneLine(r.title)} — ${r.url}`).join('\n'));
        const reply = String((await llm.complete(renderPrompt('darkwebFilter.txt', { query: row.query, limit: maxScrape, results: listing }))) ?? '').trim();
        const chosen = chosenIndices(reply, results.length, maxScrape).map(n => results[n - 1]);
        // An empty answer is the model saying nothing fits. A non-empty one
        // without result numbers is the model not following the format, and
        // claiming "nothing relevant" for it would be a verdict nobody gave.
        if (chosen.length === 0 && reply) {
            return finish({ status: 'failed', error: 'The model did not answer with result numbers, so no page was chosen to read.' });
        }
        if (chosen.length === 0) return finish({ status: 'nothing_relevant' });
        await store.update(id, { selected: chosen.map(({ url, title }) => ({ url, title })) });

        // Scrape — held in memory only.
        await progress('scrape');
        const pages = [];
        for (const result of chosen) {
            try {
                const page = await fetchText(result.url);
                const text = String(page.text ?? '').slice(0, contentChars);
                if (text.trim()) pages.push({ url: result.url, text });
            } catch (err) {
                logger.info({ investigation: id, err: err.message }, 'Investigation page could not be read');
            }
        }
        if (pages.length === 0) return finish({ status: 'nothing_readable' });

        // Summarize.
        await progress('summarize');
        const report = await llm.complete(
            renderPrompt(preset.prompt, {
                query: row.query,
                customInstructions: row.custom_instructions ?? '',
                sources: pages.map(p => untrustedBlock(p.url, p.text)).join('\n\n'),
            }),
            { maxTokens: REPORT_TOKENS, ...LONG_CALL }
        );
        pages.length = 0;
        if (!report) return finish({ status: 'failed', error: 'The model returned no report.' });
        const reportMd = withAllSections(report, preset.sections);

        // Pivots — a convenience; a failure here does not fail the report.
        await progress('pivots');
        let pivots = [];
        try {
            pivots = pivotsFrom(await llm.complete(renderPrompt('darkwebPivots.txt', { query: row.query, report: untrustedBlock(`investigation ${id} report`, reportMd) })));
        } catch (err) {
            logger.info({ investigation: id, err: err.message }, 'Pivot suggestions failed');
        }

        return finish({ status: 'ok', report_md: reportMd, pivots });
    } catch (err) {
        logger.warn({ investigation: id, err: err.message }, 'Investigation failed');
        return finish({ status: 'failed', error: err.message });
    }
}

export default runInvestigation;
