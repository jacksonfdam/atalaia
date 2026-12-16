import { jest } from '@jest/globals';

/**
 * The model assessment of a breach incident or a dork finding: what the model
 * sees (masked evidence only), how its reply is read, and that every failure
 * becomes a stored error rather than a thrown one.
 */

const complete = jest.fn();
const createLLMAdapter = jest.fn(async () => ({ complete }));
const renderPrompt = jest.fn((name, vars) => `${name}:${JSON.stringify(vars)}`);
const resolveLlmConfig = jest.fn();
const settings = new Map();
const getSetting = jest.fn(async key => settings.get(key));

jest.unstable_mockModule('../../../src/infrastructure/llm/llmAdapter.js', () => ({ createLLMAdapter, renderPrompt }));
jest.unstable_mockModule('../../../src/infrastructure/llm/llmConfig.js', () => ({ resolveLlmConfig }));
jest.unstable_mockModule('../../../src/infrastructure/settings.js', () => ({ getSetting }));

const { buildAssessmentInput, parseAssessment, generateAssessment, assessmentAvailable } = await import(
    '../../../src/application/assessFinding.js'
);

const VALID = { summary: 's', risk: 'HIGH', reasoning: 'r', nextSteps: ['rotate the password'] };

const reconRow = {
    id: 5,
    assetValue: 'a@acme.com',
    category: 'LEAKED_DATA',
    url: 'https://pastebin.com/x',
    provider: 'serpapi',
    verdict: 'match',
    reason: null,
    severity: 'HIGH',
    evidenceHint: '•••• (14 chars)',
    evidenceCipher: 'CIPHERTEXT-SECRET',
    snippet: 'a@acme.com:hunter2',
};
const breachRow = {
    id: 9,
    title: 'Credential leak',
    sourceName: 'manual',
    recordCount: 3,
    severity: 'CRITICAL',
    evidence: { assetKind: 'EMAIL', assetValue: 'a@acme.com', evidenceHint: 'a@acme.com:••••' },
    rawEvidence: 'a@acme.com:hunter2',
};

beforeEach(() => {
    complete.mockReset();
    createLLMAdapter.mockClear();
    settings.clear();
    settings.set('aiAssessment.enabled', true);
    resolveLlmConfig.mockResolvedValue({ ready: true, provider: 'anthropic', model: 'claude-x' });
});

describe('parseAssessment', () => {
    test('caps what the model may write, so an alert cannot grow without bound', () => {
        const long = 'x'.repeat(5000);
        const out = parseAssessment(
            JSON.stringify({ summary: long, risk: 'LOW', reasoning: long, nextSteps: Array(20).fill(long) })
        );
        expect(out.summary.length).toBeLessThanOrEqual(600);
        expect(out.reasoning.length).toBeLessThanOrEqual(300);
        expect(out.nextSteps.length).toBeLessThanOrEqual(5);
        for (const step of out.nextSteps) expect(step.length).toBeLessThanOrEqual(200);
    });

    test('reads plain JSON', () => {
        expect(parseAssessment(JSON.stringify(VALID))).toEqual(VALID);
    });

    test('reads fenced JSON and JSON after a leading sentence', () => {
        expect(parseAssessment('```json\n' + JSON.stringify(VALID) + '\n```')).toEqual(VALID);
        expect(parseAssessment('Here is my assessment: ' + JSON.stringify(VALID) + ' Hope it helps.')).toEqual(VALID);
    });

    test('rejects a risk outside the enum and a missing summary', () => {
        expect(parseAssessment(JSON.stringify({ ...VALID, risk: 'SEVERE' }))).toBeNull();
        const { summary, ...noSummary } = VALID;
        expect(parseAssessment(JSON.stringify(noSummary))).toBeNull();
        expect(parseAssessment('not json')).toBeNull();
    });
});

describe('buildAssessmentInput', () => {
    test('a recon input never carries the cipher or the raw snippet', () => {
        const text = JSON.stringify(buildAssessmentInput('recon', reconRow, null));
        expect(text).not.toContain('CIPHERTEXT-SECRET');
        expect(text).not.toContain('hunter2');
        expect(text).toContain('•••• (14 chars)');
    });

    test('a breach input takes the asset, never the raw evidence', () => {
        const input = buildAssessmentInput('breach', breachRow, { kind: 'EMAIL', value: 'a@acme.com' });
        expect(input.assetKind).toBe('EMAIL');
        expect(input.assetValue).toBe('a@acme.com');
        expect(JSON.stringify(input)).not.toContain('hunter2');
    });

    test('a breach input with no asset falls back to the redacted summary, then unknown', () => {
        expect(buildAssessmentInput('breach', breachRow, null).assetValue).toBe('a@acme.com');
        expect(buildAssessmentInput('breach', { ...breachRow, evidence: {} }, null).assetValue).toBe('unknown');
    });
});

describe('generateAssessment', () => {
    test('stores the parsed reply with the model and a timestamp', async () => {
        complete.mockResolvedValue(JSON.stringify(VALID));
        const a = await generateAssessment('recon', reconRow, null, { timeoutMs: 1000 });
        expect(a).toMatchObject({ ...VALID, model: 'claude-x' });
        expect(Date.parse(a.generatedAt)).not.toBeNaN();
        expect(renderPrompt.mock.calls.at(-1)[0]).toBe('assessReconFinding.txt');
    });

    test('asks for a reply long enough to hold a full assessment', async () => {
        complete.mockResolvedValue(JSON.stringify(VALID));
        await generateAssessment('recon', reconRow, null, { timeoutMs: 1000 });
        // Capped text (600 + 300 + 5 × 200 characters) plus the JSON around it.
        expect(complete.mock.calls[0][1].maxTokens).toBeGreaterThanOrEqual(800);
    });

    test('an unparseable reply becomes a stored error', async () => {
        complete.mockResolvedValue('I think it is bad.');
        const a = await generateAssessment('breach', breachRow, null, { timeoutMs: 1000 });
        expect(a).toMatchObject({ error: 'unparseable model reply', model: 'claude-x' });
        expect(renderPrompt.mock.calls.at(-1)[0]).toBe('assessBreachIncident.txt');
    });

    test('a timeout aborts the request, so a slow model is not left working', async () => {
        let signal;
        complete.mockImplementation((_prompt, options) => {
            signal = options?.signal;
            return new Promise(() => {});
        });
        const out = await generateAssessment('recon', reconRow, null, { timeoutMs: 30 });
        expect(out.error).toBe('timed out');
        expect(signal?.aborted).toBe(true);
    });

    test('a model that never answers times out', async () => {
        complete.mockImplementation(() => new Promise(() => {}));
        const a = await generateAssessment('recon', reconRow, null, { timeoutMs: 50 });
        expect(a).toMatchObject({ error: 'timed out' });
    });

    test('a thrown error is retried once while time remains', async () => {
        complete.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(JSON.stringify(VALID));
        const a = await generateAssessment('recon', reconRow, null, { timeoutMs: 1000 });
        expect(a.risk).toBe('HIGH');
        expect(complete).toHaveBeenCalledTimes(2);
    });

    test('switched off, or no model ready, writes nothing', async () => {
        settings.set('aiAssessment.enabled', false);
        expect(await generateAssessment('recon', reconRow, null, { timeoutMs: 1000 })).toBeNull();
        settings.set('aiAssessment.enabled', true);
        resolveLlmConfig.mockResolvedValue({ ready: false, reason: 'No model configured' });
        expect(await generateAssessment('recon', reconRow, null, { timeoutMs: 1000 })).toBeNull();
        expect(complete).not.toHaveBeenCalled();
    });
});

describe('assessmentAvailable', () => {
    test('only when switched on and a model is ready', async () => {
        expect(await assessmentAvailable()).toBe(true);
        settings.set('aiAssessment.enabled', false);
        expect(await assessmentAvailable()).toBe(false);
        settings.set('aiAssessment.enabled', true);
        resolveLlmConfig.mockResolvedValue({ ready: false });
        expect(await assessmentAvailable()).toBe(false);
    });
});
