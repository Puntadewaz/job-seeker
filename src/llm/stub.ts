import { type LlmProvider, type LlmRequest, type LlmResponse } from './types.js';

/**
 * Provider tiruan untuk tes dan demo UI. Tidak memanggil jaringan.
 * Token dihitung kasar (≈4 karakter per token) agar alur biaya tetap teruji.
 */
export function createStubProvider(opts: { fixedResponse: string }): LlmProvider {
  return {
    name: 'stub',
    model: 'stub',
    async complete(req: LlmRequest): Promise<LlmResponse> {
      return {
        text: opts.fixedResponse,
        tokensIn: Math.ceil((req.system.length + req.user.length) / 4),
        tokensOut: Math.ceil(opts.fixedResponse.length / 4),
        model: 'stub',
      };
    },
  };
}
