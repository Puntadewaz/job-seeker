import { LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from './types.js';

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

/**
 * Provider untuk endpoint kompatibel OpenAI (POST {baseUrl}/chat/completions).
 * Dipakai untuk DeepSeek (default) dan penyedia lain yang kompatibel.
 * `name` dicatat di usage sebagai nama provider. Beberapa model baru menolak
 * `max_tokens` dan butuh `max_completion_tokens`; verifikasi per penyedia
 * sebelum publish.
 */
export function createOpenAiCompatibleProvider(opts: {
  name?: string;
  baseUrl: string;
  model: string;
  apiKey?: string | undefined;
}): LlmProvider {
  return {
    name: opts.name ?? 'openai-compatible',
    model: opts.model,
    async complete(req: LlmRequest): Promise<LlmResponse> {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;

      let res: Response;
      try {
        res = await fetch(`${opts.baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: opts.model,
            temperature: 0.2,
            max_tokens: req.maxOutputTokens,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: req.system },
              { role: 'user', content: req.user },
            ],
          }),
          signal: AbortSignal.timeout(req.timeoutMs),
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        throw new LlmError(timedOut ? 'timeout' : 'upstream', 'Penyedia LLM tidak dapat dihubungi.');
      }

      if (!res.ok) throw new LlmError('upstream', `Penyedia LLM merespons HTTP ${res.status}.`);

      const data = (await res.json()) as ChatCompletionResponse;
      const choice = data.choices?.[0];
      const text = choice?.message?.content;
      if (typeof text !== 'string') throw new LlmError('bad_response', 'Respons penyedia LLM tidak valid.');
      // Keluaran terpotong oleh max_tokens: JSON pasti rusak. Tolak dengan jelas.
      if (choice?.finish_reason === 'length') {
        throw new LlmError('bad_response', 'Output penyedia LLM terpotong (batas token).');
      }

      return {
        text,
        tokensIn: toCount(data.usage?.prompt_tokens),
        tokensOut: toCount(data.usage?.completion_tokens),
        model: opts.model,
      };
    },
  };
}

function toCount(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}
