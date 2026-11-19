export interface LlmRequest {
  system: string;
  user: string;
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface LlmResponse {
  text: string;
  tokensIn: number;
  tokensOut: number;
  model: string;
}

/** Kontrak tunggal untuk semua provider. Ganti provider = ganti implementasi, tanpa menyentuh service. */
export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export class LlmError extends Error {
  constructor(
    readonly kind: 'timeout' | 'upstream' | 'bad_response',
    message: string,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}
