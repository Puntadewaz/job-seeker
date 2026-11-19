import { z } from 'zod';

const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-v4-pro';

const EnvSchema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATA_DIR: z.string().min(1).default('./data'),

  LLM_PROVIDER: z.enum(['deepseek', 'ollama', 'openai-compatible', 'stub']).default('deepseek'),
  LLM_MODEL: z.string().min(1).optional(),
  LLM_BASE_URL: z.url().optional(),
  LLM_API_KEY: z.string().min(1).optional(),
  DEEPSEEK_API_KEY: z.string().min(1).optional(),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(4000),

  CV_MAX_PAGES: z.coerce.number().int().positive().default(3),
  CV_MAX_CHARS: z.coerce.number().int().positive().default(12_000),
  CV_MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(2 * 1024 * 1024),

  QUOTA_GLOBAL_DAILY: z.coerce.number().int().nonnegative().default(200),
  QUOTA_PER_IP_DAILY: z.coerce.number().int().nonnegative().default(3),
});

export type LlmProviderName = 'deepseek' | 'ollama' | 'openai-compatible' | 'stub';

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  llm: {
    provider: LlmProviderName;
    model: string;
    baseUrl: string;
    /** Kunci API penyedia. Tidak pernah ditulis ke log, respons, atau database. */
    apiKey: string | undefined;
    timeoutMs: number;
    maxOutputTokens: number;
  };
  cv: { maxPages: number; maxChars: number; maxUploadBytes: number };
  quota: { global: number; perIp: number };
}

/**
 * Membaca konfigurasi dari env. Gagal cepat (fail-fast) saat startup bila
 * konfigurasi tidak lengkap, bukan saat request pertama.
 * Pesan error tidak memuat nilai rahasia.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // Nilai kosong (mis. `LLM_MODEL=` hasil salin .env.example) diperlakukan sebagai belum diisi.
  const filled = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = EnvSchema.safeParse(filled);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Konfigurasi env tidak valid: ${details}`);
  }
  const e = parsed.data;

  const llm = resolveLlm(e);

  return {
    host: e.HOST,
    port: e.PORT,
    dataDir: e.DATA_DIR,
    llm: {
      ...llm,
      timeoutMs: e.LLM_TIMEOUT_MS,
      maxOutputTokens: e.LLM_MAX_OUTPUT_TOKENS,
    },
    cv: {
      maxPages: e.CV_MAX_PAGES,
      maxChars: e.CV_MAX_CHARS,
      maxUploadBytes: e.CV_MAX_UPLOAD_BYTES,
    },
    quota: { global: e.QUOTA_GLOBAL_DAILY, perIp: e.QUOTA_PER_IP_DAILY },
  };
}

type ParsedEnv = z.infer<typeof EnvSchema>;

function resolveLlm(e: ParsedEnv): Pick<AppConfig['llm'], 'provider' | 'model' | 'baseUrl' | 'apiKey'> {
  switch (e.LLM_PROVIDER) {
    case 'deepseek': {
      if (!e.DEEPSEEK_API_KEY) {
        throw new Error('DEEPSEEK_API_KEY wajib diisi untuk LLM_PROVIDER=deepseek (isi di .env, jangan di kode).');
      }
      return {
        provider: 'deepseek',
        model: e.LLM_MODEL ?? DEEPSEEK_DEFAULT_MODEL,
        baseUrl: trimSlash(e.LLM_BASE_URL ?? DEEPSEEK_DEFAULT_BASE_URL),
        apiKey: e.DEEPSEEK_API_KEY,
      };
    }
    case 'ollama': {
      if (!e.LLM_MODEL) throw new Error('LLM_MODEL wajib diisi untuk LLM_PROVIDER=ollama');
      return {
        provider: 'ollama',
        model: e.LLM_MODEL,
        baseUrl: trimSlash(e.LLM_BASE_URL ?? 'http://127.0.0.1:11434'),
        apiKey: undefined,
      };
    }
    case 'openai-compatible': {
      if (!e.LLM_MODEL) throw new Error('LLM_MODEL wajib diisi untuk LLM_PROVIDER=openai-compatible');
      if (!e.LLM_BASE_URL) throw new Error('LLM_BASE_URL wajib diisi untuk LLM_PROVIDER=openai-compatible');
      return {
        provider: 'openai-compatible',
        model: e.LLM_MODEL,
        baseUrl: trimSlash(e.LLM_BASE_URL),
        apiKey: e.LLM_API_KEY,
      };
    }
    case 'stub':
      return { provider: 'stub', model: 'stub', baseUrl: '', apiKey: undefined };
  }
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}
