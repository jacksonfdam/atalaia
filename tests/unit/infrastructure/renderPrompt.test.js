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
    // One closing marker in the rules line, one closing the page.
    expect(out.split(UNTRUSTED_CLOSE)).toHaveLength(3);
});
