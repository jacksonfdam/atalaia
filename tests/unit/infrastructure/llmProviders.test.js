/**
 * What a failed completion says.
 *
 * A provider used to return null for every failure, so "the model returned
 * nothing" was the console's answer to a wrong endpoint, a missing model, a
 * rejected key and a stopped server alike. Each one now names itself.
 */
import { describe, test, expect, jest, beforeEach } from '@jest/globals';

const post = jest.fn();
jest.unstable_mockModule('axios', () => ({ default: { post } }));

const { OllamaProvider } = await import('#app/infrastructure/llm/ollamaProvider.js');
const { OpenAIProvider } = await import('#app/infrastructure/llm/openaiProvider.js');
const { AnthropicProvider } = await import('#app/infrastructure/llm/anthropicProvider.js');

/** An axios rejection, as the provider sees it. */
function httpError(status, data) {
    return Object.assign(new Error(`Request failed with status code ${status}`), {
        response: { status, data },
    });
}

function refused() {
    return Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' });
}

beforeEach(() => post.mockReset());

describe('Ollama', () => {
    test('posts to /api/generate off the base, whatever the endpoint field held', async () => {
        post.mockResolvedValue({ data: { response: 'yes' } });

        // The endpoint that caused the original report.
        const answer = await new OllamaProvider('http://localhost:11434/v1/chat', 'llama3.1').complete('hi');

        expect(answer).toBe('yes');
        expect(post.mock.calls[0][0]).toBe('http://localhost:11434/api/generate');
    });

    test('a 404 on the route points at the endpoint, not the model', async () => {
        post.mockRejectedValue(httpError(404, '404 page not found'));

        await expect(new OllamaProvider('http://localhost:11434', 'llama3.1').complete('hi')).rejects.toThrow(
            /Set the endpoint to the base URL/
        );
    });

    test('a 404 on the model says how to pull it', async () => {
        post.mockRejectedValue(httpError(404, { error: 'model "mistral" not found, try pulling it first' }));

        await expect(new OllamaProvider('http://localhost:11434', 'mistral').complete('hi')).rejects.toThrow(
            'Ollama does not have "mistral" — pull it with: ollama pull mistral'
        );
    });

    test('a refused loopback is retried through the container host gateway', async () => {
        post.mockRejectedValueOnce(refused()).mockResolvedValueOnce({ data: { response: 'yes' } });

        const answer = await new OllamaProvider('http://localhost:11434', 'llama3.1').complete('hi');

        expect(answer).toBe('yes');
        expect(post.mock.calls[1][0]).toBe('http://host.docker.internal:11434/api/generate');
    });

    test('a server that is not running says so, once the gateway fails too', async () => {
        post.mockRejectedValue(refused());

        await expect(new OllamaProvider('http://localhost:11434', 'llama3.1').complete('hi')).rejects.toThrow(
            /Nothing is listening/
        );
    });

    test('an empty completion is null, not an error — the model was reached', async () => {
        post.mockResolvedValue({ data: { response: '   ' } });

        await expect(new OllamaProvider('http://localhost:11434', 'x').complete('hi')).resolves.toBeNull();
    });
});

describe('OpenAI-compatible', () => {
    test('posts to /chat/completions off the versioned base', async () => {
        post.mockResolvedValue({ data: { choices: [{ message: { content: 'yes' } }] } });

        await new OpenAIProvider('key', 'gpt-4o-mini', 'https://api.openai.com/v1').complete('hi');

        expect(post.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions');
    });

    test('sends no Authorization header when there is no key', async () => {
        post.mockResolvedValue({ data: { choices: [{ message: { content: 'yes' } }] } });

        // Some local servers reject an empty bearer outright.
        await new OpenAIProvider('', 'local-model', 'http://localhost:1234/v1').complete('hi');

        expect(post.mock.calls[0][2].headers).toEqual({});
    });

    test('a rejected key says so', async () => {
        post.mockRejectedValue(httpError(401, { error: { message: 'Incorrect API key provided' } }));

        await expect(new OpenAIProvider('bad', 'gpt-4o-mini').complete('hi')).rejects.toThrow(
            'https://api.openai.com/v1 rejected the key: Incorrect API key provided'
        );
    });
});

describe('cancellation', () => {
    test.each([
        ['Ollama', () => new OllamaProvider('http://ollama.internal:11434', 'llama3.1'), { response: 'yes' }],
        ['OpenAI-compatible', () => new OpenAIProvider('key', 'gpt-4o-mini'), { choices: [{ message: { content: 'yes' } }] }],
        ['Anthropic', () => new AnthropicProvider({ apiKey: 'k', model: 'claude-x' }), { content: [{ type: 'text', text: 'yes' }] }],
    ])('%s hands the caller\'s abort signal to the request', async (_name, make, data) => {
        post.mockResolvedValue({ data });
        const controller = new AbortController();
        await make().complete('hi', { signal: controller.signal });
        expect(post.mock.calls[0][2].signal).toBe(controller.signal);
    });
});

describe('reply length', () => {
    test('OpenAI-compatible keeps its default and takes a caller\'s longer limit', async () => {
        post.mockResolvedValue({ data: { choices: [{ message: { content: 'yes' } }] } });
        await new OpenAIProvider('key', 'gpt-4o-mini').complete('hi');
        await new OpenAIProvider('key', 'gpt-4o-mini').complete('hi', { maxTokens: 800 });
        expect(post.mock.calls[0][1].max_tokens).toBe(150);
        expect(post.mock.calls[1][1].max_tokens).toBe(800);
    });

    test('Anthropic keeps its default and takes a caller\'s longer limit', async () => {
        post.mockResolvedValue({ data: { content: [{ type: 'text', text: 'yes' }] } });
        await new AnthropicProvider({ apiKey: 'k', model: 'claude-x' }).complete('hi');
        await new AnthropicProvider({ apiKey: 'k', model: 'claude-x' }).complete('hi', { maxTokens: 800 });
        expect(post.mock.calls[0][1].max_tokens).toBe(300);
        expect(post.mock.calls[1][1].max_tokens).toBe(800);
    });
});

describe('long calls', () => {
    test('every provider takes a caller\'s longer timeout', async () => {
        post.mockResolvedValue({ data: { choices: [{ message: { content: 'yes' } }], content: [{ type: 'text', text: 'yes' }], response: 'yes' } });
        await new OpenAIProvider('key', 'gpt-4o-mini').complete('hi', { timeoutMs: 180_000 });
        await new AnthropicProvider({ apiKey: 'k', model: 'claude-x' }).complete('hi', { timeoutMs: 180_000 });
        await new OllamaProvider('http://localhost:11434', 'llama3.1').complete('hi', { timeoutMs: 180_000 });
        expect(post.mock.calls.map(c => c[2].timeout)).toEqual([180_000, 180_000, 180_000]);
    });

    test('Ollama is given a context large enough for the prompt, and a reply limit', async () => {
        post.mockResolvedValue({ data: { response: 'yes' } });
        await new OllamaProvider('http://localhost:11434', 'llama3.1').complete('hi', { contextTokens: 16384, maxTokens: 3000 });
        await new OllamaProvider('http://localhost:11434', 'llama3.1').complete('hi');
        expect(post.mock.calls[0][1].options).toEqual({ num_ctx: 16384, num_predict: 3000 });
        expect(post.mock.calls[1][1].options).toBeUndefined();
    });
});
