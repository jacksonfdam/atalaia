import * as investigationStore from '../infrastructure/darkweb/investigationStore.js';
import { renderPrompt } from '../infrastructure/llm/llmAdapter.js';
import { presetById, untrustedBlock } from './investigationPresets.js';

/**
 * Answer a follow-up question about a finished investigation, from its saved
 * report and result list only. The pages themselves were never kept, so the
 * model cannot reach past what the report already says. Both are wrapped as
 * untrusted: the report quotes pages, and the results are engine output.
 *
 * @param {object} row  The investigation
 * @param {string} question
 * @param {{ llm: { complete: Function }, store?: object }} deps
 * @returns {Promise<{ question: string, answer: string, investigation: object }>}
 */
export async function answerInvestigationFollowup(row, question, { llm, store = investigationStore }) {
    const preset = presetById(row.preset) ?? presetById('threat_intel');
    const results = (row.results ?? []).map((r, i) => `${i + 1}. ${r.title} — ${r.url}${r.hostLabel ? ` (${r.hostLabel})` : ''}`).join('\n');
    const answer = await llm.complete(
        renderPrompt('darkwebFollowup.txt', {
            persona: preset.persona,
            query: row.query,
            report: untrustedBlock(`investigation ${row.id} report`, row.report_md ?? ''),
            results: untrustedBlock(`investigation ${row.id} results`, results),
            question,
        }),
        // A report and fifty results in, a few paragraphs out.
        { maxTokens: 800, timeoutMs: 120_000, contextTokens: 16_384 }
    );
    if (!answer || !String(answer).trim()) throw new Error('The model gave no answer.');
    const investigation = await store.followup(row.id, question, String(answer).trim());
    return { question, answer: String(answer).trim(), investigation };
}
