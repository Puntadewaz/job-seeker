import type { AppConfig } from '../config.js';
import { createOllamaProvider } from './ollama.js';
import { createOpenAiCompatibleProvider } from './openai-compatible.js';
import { createStubProvider } from './stub.js';
import type { LlmProvider } from './types.js';
import { STUB_RESPONSE } from './stub-response.js';

export function createLlmProvider(config: AppConfig): LlmProvider {
  const { provider, model, baseUrl, apiKey } = config.llm;
  switch (provider) {
    case 'deepseek':
      // DeepSeek memakai protokol chat/completions kompatibel OpenAI.
      return createOpenAiCompatibleProvider({ name: 'deepseek', baseUrl, model, apiKey });
    case 'ollama':
      return createOllamaProvider({ baseUrl, model });
    case 'openai-compatible':
      return createOpenAiCompatibleProvider({ baseUrl, model, apiKey });
    case 'stub':
      return createStubProvider({ fixedResponse: STUB_RESPONSE });
  }
}
