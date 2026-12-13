import type { HostConfig } from '../config.js';
import { GeminiProvider } from './gemini.js';
import { MockProvider } from './mock.js';
import type { LlmProvider } from './types.js';

/** Chooses the LLM from LLM_PROVIDER. Falls back to the mock (with a warning) if no Gemini key is set. */
export function createProvider(cfg: HostConfig): LlmProvider {
  if (cfg.LLM_PROVIDER === 'gemini') {
    if (cfg.GEMINI_API_KEY)
      return new GeminiProvider(cfg.GEMINI_API_KEY, cfg.GEMINI_MODEL, cfg.GEMINI_TIMEOUT_MS);
    console.warn('[host] LLM_PROVIDER=gemini but GEMINI_API_KEY is empty: using the mock provider.');
  }
  return new MockProvider();
}
