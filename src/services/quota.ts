import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError, ERROR_CODES } from '../http/errors.js';
import type { Store } from './store.js';

export interface QuotaLimits {
  global: number;
  perIp: number;
  perIpPerMinute: number;
}

export interface QuotaReservation {
  day: string;
  ipScope: string;
}

const DAY_TTL_SECONDS = 2 * 24 * 60 * 60;
const MINUTE_TTL_SECONDS = 2 * 60;

/** Hari kuota memakai zona waktu Indonesia agar "coba besok" sesuai pengguna. */
export function quotaDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Rate limit per menit dan kuota harian (global + per IP).
 *
 * Setiap pengecekan memakai counter atomik: increment dulu, lalu batalkan bila melewati batas.
 * Bila penyimpanan tidak tersedia, permintaan DITOLAK (fail-closed) dengan 503. Ini mencegah
 * pemanggilan LLM berbayar tanpa kontrol kuota.
 */
export class QuotaService {
  constructor(
    private readonly store: Store,
    private readonly limits: QuotaLimits,
    private readonly ipSecret: string,
  ) {}

  /** Batas jendela 1 menit per IP. Lempar RATE_LIMITED (429) bila terlampaui. */
  async checkRateLimit(ip: string, now: Date = new Date()): Promise<void> {
    const minute = Math.floor(now.getTime() / 60_000);
    const key = `rl:ip:${this.hashIp(ip)}:${minute}`;
    const count = await this.guard(() => this.store.incrementCounter(key, MINUTE_TTL_SECONDS));
    if (count > this.limits.perIpPerMinute) {
      throw new AppError(429, ERROR_CODES.RATE_LIMITED, 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.');
    }
  }

  /**
   * Lempar QUOTA_EXCEEDED bila salah satu batas harian sudah habis; jika tidak, reservasi
   * dikembalikan. Panggil `release` bila analisis gagal, agar kegagalan model tidak memakan jatah.
   */
  async reserve(ip: string, now: Date = new Date()): Promise<QuotaReservation> {
    const day = quotaDay(now);
    const ipScope = `ip:${this.hashIp(ip)}`;
    const globalKey = `quota:global:${day}`;
    const ipKey = `quota:${ipScope}:${day}`;

    const globalCount = await this.guard(() => this.store.incrementCounter(globalKey, DAY_TTL_SECONDS));
    if (globalCount > this.limits.global) {
      await this.guard(() => this.store.decrementCounter(globalKey));
      throw new AppError(429, ERROR_CODES.QUOTA_EXCEEDED, 'Kuota analisis hari ini sudah habis. Silakan coba lagi besok.');
    }

    const ipCount = await this.guard(() => this.store.incrementCounter(ipKey, DAY_TTL_SECONDS));
    if (ipCount > this.limits.perIp) {
      await this.guard(() => this.store.decrementCounter(ipKey));
      await this.guard(() => this.store.decrementCounter(globalKey));
      throw new AppError(429, ERROR_CODES.QUOTA_EXCEEDED, 'Anda sudah mencapai batas analisis hari ini. Silakan coba lagi besok.');
    }

    return { day, ipScope };
  }

  /** Kembalikan satu slot kuota. Dipanggil hanya bila analisis gagal. */
  async release(reservation: QuotaReservation): Promise<void> {
    await this.guard(() => this.store.decrementCounter(`quota:global:${reservation.day}`));
    await this.guard(() => this.store.decrementCounter(`quota:${reservation.ipScope}:${reservation.day}`));
  }

  /** IP tidak disimpan mentah; hanya HMAC dengan secret. */
  hashIp(ip: string): string {
    return createHmac('sha256', this.ipSecret).update(ip).digest('hex').slice(0, 32);
  }

  /** Error penyimpanan apa pun menjadi 503 generik (fail-closed); detail tidak ke klien. */
  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(503, ERROR_CODES.SERVICE_UNAVAILABLE, 'Layanan sedang tidak tersedia. Silakan coba lagi beberapa saat.');
    }
  }
}

/** Secret untuk hash IP (lokal). Dibuat sekali dan disimpan di DATA_DIR (mode 0600). */
export function loadOrCreateIpSecret(dataDir: string): string {
  const path = join(dataDir, 'ip-hash.key');
  if (existsSync(path)) return readFileSync(path, 'utf8').trim();
  const secret = randomBytes(32).toString('hex');
  writeFileSync(path, secret, { mode: 0o600, flag: 'wx' });
  return secret;
}
