/**
 * Port interface for LLM providers.
 * Infrastructure implementations (OpenAI, Ollama, etc.) must fulfill this contract.
 */
export class LLMPort {
  /**
   * Send a prompt to the LLM and return the completion.
   * @param {string} prompt
   * @param {{ signal?: AbortSignal, maxTokens?: number }} [options] An aborted signal cancels the
   *   request; maxTokens raises the provider's default reply length
   * @returns {Promise<string|null>} The completion text, or null on failure
   */
  async complete(prompt, options) {
    throw new Error('LLMPort.complete() not implemented');
  }
}
