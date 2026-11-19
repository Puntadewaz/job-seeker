import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError, ERROR_CODES } from '../http/errors.js';
import type { Store } from './store.js';

export interface QuotaLimits {
  global: number;
  perIp: number;
}

export interface QuotaReservation {
  day: string;
  ipScope: string;
}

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
 * Kuota harian global + per IP. Cek dan increment dilakukan dalam satu blok
 * sinkron (node:sqlite sinkron), sehingga tidak ada race antar-request.
 */
export class QuotaService {
  constructor(
    private readonly store: Store,
    private readonly limits: QuotaLimits,
    private readonly ipSecret: string,
  ) {}

  /**
   * Lempar QUOTA_EXCEEDED bila salah satu batas sudah habis; jika tidak, pesan
   * kuota dipotong dan dikembalikan sebagai reservasi. Panggil `release` bila
   * analisis gagal, agar kegagalan model tidak menghabiskan kuota pengguna.
   */
  reserve(ip: string, now: Date = new Date()): QuotaReservation {
    const day = quotaDay(now);
    const ipScope = `ip:${this.hashIp(ip)}`;

    if (this.store.getQuotaCount('global', day) >= this.limits.global) {
      throw new AppError(
        429,
        ERROR_CODES.QUOTA_EXCEEDED,
        'Kuota analisis hari ini sudah habis. Silakan coba lagi besok.',
      );
    }
    if (this.store.getQuotaCount(ipScope, day) >= this.limits.perIp) {
      throw new AppError(
        429,
        ERROR_CODES.QUOTA_EXCEEDED,
        'Anda sudah mencapai batas analisis hari ini. Silakan coba lagi besok.',
      );
    }

    this.store.incrementQuota('global', day);
    this.store.incrementQuota(ipScope, day);
    return { day, ipScope };
  }

  /** Kembalikan satu slot kuota. Dipanggil hanya bila analisis gagal. */
  release(reservation: QuotaReservation): void {
    this.store.incrementQuota('global', reservation.day, -1);
    this.store.incrementQuota(reservation.ipScope, reservation.day, -1);
  }

  /** IP tidak disimpan mentah; hanya HMAC dengan secret lokal. */
  hashIp(ip: string): string {
    return createHmac('sha256', this.ipSecret).update(ip).digest('hex').slice(0, 32);
  }
}

/** Secret untuk hash IP. Dibuat sekali dan disimpan di DATA_DIR (mode 0600). */
export function loadOrCreateIpSecret(dataDir: string): string {
  const path = join(dataDir, 'ip-hash.key');
  if (existsSync(path)) return readFileSync(path, 'utf8').trim();
  const secret = randomBytes(32).toString('hex');
  writeFileSync(path, secret, { mode: 0o600, flag: 'wx' });
  return secret;
}
