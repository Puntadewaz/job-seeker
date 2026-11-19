import { z } from 'zod';

const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-v4-pro';

const EnvSchema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATA_DIR: z.string().min(1).default('./data'),
  /** Di-set otomatis oleh Vercel. Mengaktifkan mode produksi yang ketat (lihat loadConfig). */
  VERCEL: z.string().optional(),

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
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(5),

  /** Secret hash IP. Wajib di Vercel (filesystem ephemeral); lokal boleh dibiarkan kosong. */
  IP_HASH_SECRET: z.string().min(32).optional(),

  /** Penyimpanan durable (Upstash Redis REST). Wajib di Vercel; lokal boleh kosong (pakai SQLite). */
  UPSTASH_REDIS_REST_URL: z.url().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().min(1).optional(),

  /** Cloudflare Turnstile. Wajib di Vercel; lokal boleh kosong (captcha dimatikan, dicatat saat start). */
  TURNSTILE_SITE_KEY: z.string().min(1).optional(),
  TURNSTILE_SECRET_KEY: z.string().min(1).optional(),
});

export type LlmProviderName = 'deepseek' | 'ollama' | 'openai-compatible' | 'stub';

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  /** Produksi (Vercel): percayai header X-Forwarded-For dari satu proxy tepercaya. */
  isVercel: boolean;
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
  quota: { global: number; perIp: number; perIpPerMinute: number };
  /** Secret hash IP dari env. Bila kosong, secret dibuat dan disimpan di dataDir. */
  ipHashSecret: string | undefined;
  storage:
    | { kind: 'sqlite' }
    | { kind: 'redis'; url: string; token: string };
  captcha:
    | { provider: 'off' }
    | { provider: 'turnstile'; siteKey: string; secretKey: string };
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
  const isVercel = e.VERCEL !== undefined;

  const llm = resolveLlm(e);
  const storage = resolveStorage(e, isVercel);
  const captcha = resolveCaptcha(e, isVercel);

  if (isVercel && e.IP_HASH_SECRET === undefined) {
    throw new Error('IP_HASH_SECRET wajib diisi di Vercel (min 32 karakter).');
  }

  return {
    host: e.HOST,
    port: e.PORT,
    dataDir: e.DATA_DIR,
    isVercel,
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
    quota: {
      global: e.QUOTA_GLOBAL_DAILY,
      perIp: e.QUOTA_PER_IP_DAILY,
      perIpPerMinute: e.RATE_LIMIT_PER_MINUTE,
    },
    ipHashSecret: e.IP_HASH_SECRET,
    storage,
    captcha,
  };
}

type ParsedEnv = z.infer<typeof EnvSchema>;

function resolveStorage(e: ParsedEnv, isVercel: boolean): AppConfig['storage'] {
  const hasUrl = e.UPSTASH_REDIS_REST_URL !== undefined;
  const hasToken = e.UPSTASH_REDIS_REST_TOKEN !== undefined;
  if (hasUrl !== hasToken) {
    throw new Error('UPSTASH_REDIS_REST_URL dan UPSTASH_REDIS_REST_TOKEN harus diisi berdua.');
  }
  if (hasUrl && e.UPSTASH_REDIS_REST_URL && e.UPSTASH_REDIS_REST_TOKEN) {
    return { kind: 'redis', url: e.UPSTASH_REDIS_REST_URL, token: e.UPSTASH_REDIS_REST_TOKEN };
  }
  // Di Vercel, filesystem tidak persisten: kuota dan rate limit wajib di Redis, tidak boleh SQLite.
  if (isVercel) {
    throw new Error('UPSTASH_REDIS_REST_URL dan UPSTASH_REDIS_REST_TOKEN wajib diisi di Vercel.');
  }
  return { kind: 'sqlite' };
}

function resolveCaptcha(e: ParsedEnv, isVercel: boolean): AppConfig['captcha'] {
  const hasSite = e.TURNSTILE_SITE_KEY !== undefined;
  const hasSecret = e.TURNSTILE_SECRET_KEY !== undefined;
  if (hasSite !== hasSecret) {
    throw new Error('TURNSTILE_SITE_KEY dan TURNSTILE_SECRET_KEY harus diisi berdua.');
  }
  if (hasSite && e.TURNSTILE_SITE_KEY && e.TURNSTILE_SECRET_KEY) {
    return { provider: 'turnstile', siteKey: e.TURNSTILE_SITE_KEY, secretKey: e.TURNSTILE_SECRET_KEY };
  }
  if (isVercel) {
    throw new Error('TURNSTILE_SITE_KEY dan TURNSTILE_SECRET_KEY wajib diisi di Vercel.');
  }
  return { provider: 'off' };
}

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
