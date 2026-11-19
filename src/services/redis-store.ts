import { AppError, ERROR_CODES } from '../http/errors.js';
import type { Store, UsageRow, UsageSummary } from './store.js';

/**
 * Storage tidak terjangkau / menolak perintah. Berupa AppError 503 agar error handler
 * memetakannya tanpa detail internal (fail-closed untuk kuota, rate limit, dan event).
 */
export class StoreUnavailableError extends AppError {
  constructor(message = 'Layanan sedang tidak tersedia. Silakan coba lagi beberapa saat.') {
    super(503, ERROR_CODES.SERVICE_UNAVAILABLE, message);
    this.name = 'StoreUnavailableError';
  }
}

type Fetch = typeof fetch;

/**
 * Klien tipis untuk Upstash Redis REST (tanpa dependency tambahan).
 * Satu perintah = POST array JSON ke root URL, respons `{ "result": ... }`.
 * Lihat https://upstash.com/docs/redis/features/restapi
 * Token hanya dikirim sebagai header Authorization; tidak pernah masuk log/error.
 */
export class UpstashClient {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly opts: { timeoutMs?: number; fetchImpl?: Fetch } = {},
  ) {}

  async command<T = unknown>(args: Array<string | number>): Promise<T> {
    let res: Response;
    try {
      res = await (this.opts.fetchImpl ?? fetch)(this.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 2_000),
      });
    } catch {
      throw new StoreUnavailableError();
    }
    if (!res.ok) throw new StoreUnavailableError();

    let json: { result?: T; error?: unknown };
    try {
      json = (await res.json()) as { result?: T; error?: unknown };
    } catch {
      throw new StoreUnavailableError();
    }
    if (json.error !== undefined) throw new StoreUnavailableError();
    return json.result as T;
  }
}

const NS = 'jobseeker';
const EVENTS_KEY = `${NS}:events`;
const USAGE_KEY = `${NS}:usage`;
/** Batas panjang daftar event/usage agar penyimpanan tidak tumbuh tanpa batas. */
const LIST_CAP = 50_000;
/** Penanda analisis sukses disimpan 7 hari: cukup untuk event lanjutan dari klien. */
const SUCCESS_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Penyimpanan durable untuk Vercel. Kuota dan rate limit memakai INCR/EXPIRE (atomik per
 * kunci). Event dan usage disimpan sebagai daftar JSON yang dibatasi panjangnya.
 * Ringkasan (`usageSummary`, `eventCounts`) hanya tersedia di penyimpanan lokal; lihat README.
 */
export function createRedisStore(client: UpstashClient): Store {
  return {
    async incrementCounter(key, ttlSeconds) {
      const count = await client.command<number>(['INCR', key]);
      // Kunci sudah memuat jendela waktu (hari / menit), jadi memperbarui TTL aman.
      await client.command(['EXPIRE', key, ttlSeconds]);
      return Number(count);
    },
    async decrementCounter(key) {
      await client.command(['DECR', key]);
    },
    async insertEvent(name, analysisId, payload) {
      const entry = JSON.stringify({ name, analysisId, payload, at: new Date().toISOString() });
      await client.command(['RPUSH', EVENTS_KEY, entry]);
      await client.command(['LTRIM', EVENTS_KEY, -LIST_CAP, -1]);
    },
    async insertUsage(row: UsageRow) {
      const entry = JSON.stringify({ ...row, at: new Date().toISOString() });
      await client.command(['RPUSH', USAGE_KEY, entry]);
      await client.command(['LTRIM', USAGE_KEY, -LIST_CAP, -1]);
      if (row.status === 'ok') {
        await client.command(['SET', `${NS}:ok:${row.analysisId}`, '1', 'EX', SUCCESS_TTL_SECONDS]);
      }
    },
    async isSuccessfulAnalysis(analysisId) {
      const value = await client.command<string | null>(['GET', `${NS}:ok:${analysisId}`]);
      return value !== null;
    },
    async usageSummary(): Promise<UsageSummary> {
      throw new StoreUnavailableError('Ringkasan usage hanya tersedia dengan penyimpanan lokal (SQLite).');
    },
    async eventCounts() {
      throw new StoreUnavailableError('Ringkasan event hanya tersedia dengan penyimpanan lokal (SQLite).');
    },
    async close() {
      // Tidak ada koneksi persisten: REST bersifat stateless.
    },
  };
}
