/**
 * Values are substituted literally. String.replaceAll would read `$\``, `$'`
 * and `$&` in a value as patterns, and a page containing `$\`` could pull the
 * prompt's own closing delimiter into its untrusted block.
 */
import { test, expect } from '@jest/globals';
import { renderPrompt } from '#app/infrastructure/llm/llmAdapter.js';
import { untrustedBlock, UNTRUSTED_CLOSE } from '#app/application/investigationPresets.js';

test('replacement patterns in a value stay literal', () => {
    const page = 'before $` middle $\' and $& after';
    const out = renderPrompt('darkwebReport.threatIntel.txt', { query: 'q', customInstructions: '', sources: untrustedBlock('http://x.onion/', page) });
    expect(out).toContain(page);
    // The prompt's own closing markers, plus exactly one closing the page.
    const own = renderPrompt('darkwebReport.threatIntel.txt', { query: 'q', customInstructions: '', sources: '' }).split(UNTRUSTED_CLOSE).length - 1;
    expect(out.split(UNTRUSTED_CLOSE).length - 1).toBe(own + 1);
});
