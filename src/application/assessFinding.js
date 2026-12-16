import logger from '../infrastructure/logger.js';
import { createLLMAdapter, renderPrompt } from '../infrastructure/llm/llmAdapter.js';
import { resolveLlmConfig } from '../infrastructure/llm/llmConfig.js';
import { getSetting } from '../infrastructure/settings.js';

/**
 * The model's assessment of a breach incident or a dork finding: a short
 * summary, a risk opinion with one line of reasoning, and next steps.
 *
 * Context only. The rule severity and the notify decision never read it, and
 * the console and alerts label it as the model's.
 *
 * The model sees masked evidence only. A breach finding's raw evidence and a dork
 * finding's snippet can be plaintext credentials, and a hosted model is a third
 * party, so the input is built from an allow-list of fields: nothing encrypted,
 * nothing raw, ever.
 *
 * Every failure — timeout, a thrown error, a reply that does not parse — comes
 * back as `{ error }` to store, never as a throw: the caller is on its way to
 * sending an alert, and a model problem must not stop it.
 */

export const ASSESSMENT_RISKS = Object.freeze(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN']);

const PROMPTS = { breach: 'assessBreachIncident.txt', recon: 'assessReconFinding.txt' };

/**
 * The fields the model may see, by kind. Never evidence_cipher, raw evidence or a
 * snippet.
 * @param {'breach'|'recon'} kind
 * @param {object} row an Incident or a DorkFinding entity
 * @param {{ kind: string, value: string }|null} asset
 * @returns {object}
 */
export function buildAssessmentInput(kind, row, asset) {
    if (kind === 'breach') {
        const summary = row.evidence ?? {};
        return {
            assetKind: asset?.kind ?? summary.assetKind ?? 'unknown',
            assetValue: asset?.value ?? summary.assetValue ?? 'unknown',
            sourceName: row.sourceName ?? 'unknown',
            title: row.title ?? '',
            recordCount: row.recordCount ?? 1,
            severity: row.severity ?? 'UNKNOWN',
            evidenceHint: summary.evidenceHint ?? 'none',
        };
    }
    return {
        assetValue: row.assetValue ?? asset?.value ?? 'unknown',
        category: row.category ?? 'unknown',
        url: row.url ?? '',
        provider: row.provider ?? 'unknown',
        verdict: row.verdict ?? 'unknown',
        reason: row.reason ?? 'none',
        severity: row.severity ?? 'UNKNOWN',
        evidenceHint: row.evidenceHint ?? 'none',
    };
}

/**
 * Read the model's reply: the first `{…}` object in it (fences or a leading
 * sentence are tolerated), with every field the right shape.
 * @param {string} text
 * @returns {{ summary: string, risk: string, reasoning: string, nextSteps: string[] }|null}
 */
export function parseAssessment(text) {
    const raw = String(text ?? '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;

    let value;
    try {
        value = JSON.parse(raw.slice(start, end + 1));
    } catch {
        return null;
    }

    const risk = String(value?.risk ?? '').toUpperCase();
    const ok =
        typeof value?.summary === 'string' &&
        value.summary.trim() &&
        ASSESSMENT_RISKS.includes(risk) &&
        typeof value.reasoning === 'string' &&
        Array.isArray(value.nextSteps) &&
        value.nextSteps.every(step => typeof step === 'string');
    if (!ok) return null;

    // Capped: this text lands in alerts and the console, and a model that
    // rambles must not make either unbounded.
    return {
        summary: cap(value.summary, LIMITS.summary),
        risk,
        reasoning: cap(value.reasoning, LIMITS.reasoning),
        nextSteps: value.nextSteps.slice(0, LIMITS.steps).map(step => cap(step, LIMITS.step)),
    };
}

const LIMITS = Object.freeze({ summary: 600, reasoning: 300, steps: 5, step: 200 });

// Room for a full assessment: the capped text above (about 1,900 characters)
// plus its JSON. The providers' defaults (150 and 300 tokens) are sized for a
// CVE explanation and cut an assessment off mid-object, which then fails to parse.
const REPLY_TOKENS = 800;

function cap(text, max) {
    const t = text.trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * Whether an assessment can be generated right now: switched on, and a model
 * configured and ready. The regenerate routes answer 409 when it cannot.
 * @returns {Promise<boolean>}
 */
export async function assessmentAvailable() {
    if ((await getSetting('aiAssessment.enabled')) === false) return false;
    return (await resolveLlmConfig()).ready === true;
}

/**
 * Ask the configured model for an assessment.
 *
 * @param {'breach'|'recon'} kind
 * @param {object} row
 * @param {{ kind: string, value: string }|null} asset
 * @param {{ timeoutMs: number }} options
 * @returns {Promise<object|null>} the assessment or `{ error }` to store; null when
 *   assessment is switched off or no model is ready (nothing to store).
 */
export async function generateAssessment(kind, row, asset, { timeoutMs }) {
    if ((await getSetting('aiAssessment.enabled')) === false) return null;
    const config = await resolveLlmConfig();
    if (!config.ready) return null;

    const stamp = () => ({ model: config.model, generatedAt: new Date().toISOString() });
    const prompt = renderPrompt(PROMPTS[kind], buildAssessmentInput(kind, row, asset));
    const deadline = Date.now() + timeoutMs;

    let reply;
    let lastError = null;
    for (let attempt = 0; attempt < 2 && reply === undefined; attempt += 1) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        // Aborted on timeout, so a slow model stops working on an answer nobody
        // will read.
        const controller = new AbortController();
        try {
            const llm = await createLLMAdapter();
            reply = await withTimeout(llm.complete(prompt, { signal: controller.signal, maxTokens: REPLY_TOKENS }), remaining, controller);
        } catch (err) {
            lastError = err;
            if (err?.timedOut) break;
        }
    }

    if (reply === undefined) {
        const error = lastError?.timedOut || !lastError ? 'timed out' : String(lastError.message ?? lastError);
        logger.warn({ kind, id: row.id, error }, 'Assessment failed');
        return { error, ...stamp() };
    }

    const parsed = parseAssessment(reply);
    if (!parsed) {
        logger.warn({ kind, id: row.id }, 'Assessment reply did not parse');
        return { error: 'unparseable model reply', ...stamp() };
    }
    return { ...parsed, ...stamp() };
}

function withTimeout(promise, ms, controller) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller?.abort();
            reject(Object.assign(new Error('timed out'), { timedOut: true }));
        }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
