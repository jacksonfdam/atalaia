import { describe, test, expect } from '@jest/globals';

const { summarize: summarizeBreach } = await import('#app/infrastructure/notifiers/breachNotify.js');
const { summarize: summarizeRecon } = await import('#app/infrastructure/notifiers/reconNotify.js');

const assessment = { summary: 's', risk: 'HIGH', reasoning: 'r', nextSteps: [], model: 'm', generatedAt: 'now' };
const incident = (over = {}) => ({
    id: 1,
    title: 'Leak',
    severity: 'CRITICAL',
    sourceName: 'manual',
    recordCount: 1,
    evidence: { assetValue: 'a@acme.com', evidenceHint: 'a@acme.com:••••' },
    ...over,
});
const finding = (over = {}) => ({
    id: 2,
    assetValue: 'acme.com',
    severity: 'HIGH',
    category: 'LEAKED_DATA',
    url: 'https://pastebin.com/x',
    provider: 'serpapi',
    evidenceHint: '•••• (9 chars)',
    ...over,
});

describe.each([
    ['breach', summarizeBreach, incident, 'Severity: CRITICAL'],
    ['recon', summarizeRecon, finding, 'Severity: HIGH'],
])('%s alert text', (_name, summarize, make, severityLine) => {
    test('carries the model assessment, labelled as the model\'s, beside the rule severity', () => {
        const { text } = summarize(make({ assessment }));
        expect(text).toContain('AI risk (m): HIGH — r');
        expect(text).toContain('Summary: s');
        expect(text).toContain(severityLine);
    });

    test('says nothing about the model when the assessment failed or is missing', () => {
        for (const value of [{ error: 'timed out', model: 'm' }, null, undefined]) {
            const { text } = summarize(make({ assessment: value }));
            expect(text).not.toContain('AI risk');
            expect(text).not.toContain('Summary:');
        }
    });
});

describe('model text in an alert', () => {
    test('cannot ping a channel or a person', async () => {
        const { assessmentLines } = await import('#app/infrastructure/notifiers/assessmentLines.js');
        const lines = assessmentLines({
            ...assessment,
            summary: 'Leak! @everyone @here <!channel> <@U123> <at>Bob</at>',
            reasoning: 'see <!here>',
        }).join('\n');
        expect(lines).not.toMatch(/@(everyone|here)\b/);
        expect(lines).not.toMatch(/<[!@]|<at>/);
        expect(lines).toMatch(/Leak!/);
    });
});
