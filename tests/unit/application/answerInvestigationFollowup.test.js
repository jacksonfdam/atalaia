/**
 * A follow-up question is answered from the saved report and result list only,
 * and both reach the model inside the untrusted delimiters.
 */
import { jest, test, expect, describe } from '@jest/globals';
import { answerInvestigationFollowup } from '#app/application/answerInvestigationFollowup.js';
import { UNTRUSTED_OPEN } from '#app/application/investigationPresets.js';

const row = { id: 3, query: 'acme', preset: 'corporate', status: 'ok', report_md: '## Key Insights\n- seller "x" on forum', results: [{ url: 'http://a.onion/', title: 'Acme dump', engine: 'Torgle', hostLabel: 'forum' }] };

describe('answerInvestigationFollowup', () => {
    test('asks the model with the report and results, stores the pair', async () => {
        const llm = { complete: jest.fn(async () => 'The report names seller "x" (Key Insights).') };
        const store = { followup: jest.fn(async (_id, q, a) => ({ ...row, followups: [{ question: q, answer: a }] })) };
        const out = await answerInvestigationFollowup(row, 'who sells it?', { llm, store });
        const prompt = llm.complete.mock.calls[0][0];
        expect(prompt).toContain('STAGE:FOLLOWUP');
        expect(prompt).toContain('who sells it?');
        expect(prompt).toContain(UNTRUSTED_OPEN);
        expect(prompt).toContain('a corporate-exposure intelligence analyst');
        expect(store.followup).toHaveBeenCalledWith(3, 'who sells it?', 'The report names seller "x" (Key Insights).');
        expect(llm.complete.mock.calls[0][1]).toMatchObject({ maxTokens: expect.any(Number), timeoutMs: expect.any(Number), contextTokens: expect.any(Number) });
        expect(llm.complete.mock.calls[0][1].maxTokens).toBeGreaterThanOrEqual(600);
        expect(out.answer).toMatch(/seller/);
    });

    test('a model that answers nothing is an error, and nothing is stored', async () => {
        const store = { followup: jest.fn() };
        await expect(answerInvestigationFollowup(row, 'q', { llm: { complete: async () => null }, store })).rejects.toThrow(/no answer/);
        expect(store.followup).not.toHaveBeenCalled();
    });
});
