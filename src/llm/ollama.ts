import { LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from './types.js';

interface OllamaChatResponse {
  message?: { content?: unknown };
  prompt_eval_count?: unknown;
  eval_count?: unknown;
}

/**
 * Provider Ollama lokal (POST {baseUrl}/api/chat, stream=false).
 * Field yang dipakai: message.content, prompt_eval_count (token input),
 * eval_count (token output), options.num_predict (batas output).
 * Verifikasi ulang dengan dokumentasi Ollama saat versi berubah.
 */
export function createOllamaProvider(opts: { baseUrl: string; model: string }): LlmProvider {
  return {
    name: 'ollama',
    model: opts.model,
    async complete(req: LlmRequest): Promise<LlmResponse> {
      let res: Response;
      try {
        res = await fetch(`${opts.baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: opts.model,
            stream: false,
            format: 'json',
            messages: [
              { role: 'system', content: req.system },
              { role: 'user', content: req.user },
            ],
            options: { num_predict: req.maxOutputTokens, temperature: 0.2 },
          }),
          signal: AbortSignal.timeout(req.timeoutMs),
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        throw new LlmError(timedOut ? 'timeout' : 'upstream', 'Ollama tidak dapat dihubungi.');
      }

      if (!res.ok) throw new LlmError('upstream', `Ollama merespons HTTP ${res.status}.`);

      const data = (await res.json()) as OllamaChatResponse;
      const text = data.message?.content;
      if (typeof text !== 'string') throw new LlmError('bad_response', 'Respons Ollama tidak valid.');

      return {
        text,
        tokensIn: toCount(data.prompt_eval_count),
        tokensOut: toCount(data.eval_count),
        model: opts.model,
      };
    },
  };
}

function toCount(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}
