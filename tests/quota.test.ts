import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { AppError, ERROR_CODES } from '../src/http/errors.js';
import { QuotaService, quotaDay } from '../src/services/quota.js';
import { openSqliteStore, type Store } from '../src/services/store.js';
import { tempDir } from './helpers.js';

const stores: Store[] = [];
after(async () => {
  await Promise.all(stores.map((s) => s.close()));
});

function makeQuota(limits: { global: number; perIp: number; perIpPerMinute?: number }) {
  const store = openSqliteStore(tempDir());
  stores.push(store);
  return {
    store,
    quota: new QuotaService(store, { perIpPerMinute: 1000, ...limits }, 'test-secret-test-secret-test-secret'),
  };
}

function expectCode(code: string) {
  return (err: unknown) => {
    assert.ok(err instanceof AppError, 'harus AppError');
    assert.equal(err.code, code);
    return true;
  };
}

describe('QuotaService (harian)', () => {
  test('membatasi per IP dan memberi pesan yang jelas', async () => {
    const { quota } = makeQuota({ global: 100, perIp: 2 });
    const now = new Date('2026-11-19T05:00:00Z');
    await quota.reserve('10.0.0.1', now);
    await quota.reserve('10.0.0.1', now);
    await assert.rejects(quota.reserve('10.0.0.1', now), (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 429);
      return expectCode(ERROR_CODES.QUOTA_EXCEEDED)(err);
    });
    // IP lain tetap bisa.
    await assert.doesNotReject(quota.reserve('10.0.0.2', now));
  });

  test('batas global berlaku untuk semua IP, dan penolakan tidak memakan slot global', async () => {
    const { quota, store } = makeQuota({ global: 2, perIp: 10 });
    const now = new Date('2026-11-19T05:00:00Z');
    await quota.reserve('10.0.0.1', now);
    await quota.reserve('10.0.0.2', now);
    await assert.rejects(quota.reserve('10.0.0.3', now), expectCode(ERROR_CODES.QUOTA_EXCEEDED));
    assert.equal(await store.incrementCounter(`quota:global:${quotaDay(now)}`, 60), 3, 'hanya 2 yang diterima; penolakan dibatalkan');
  });

  test('batal (release) mengembalikan slot setelah analisis gagal', async () => {
    const { quota } = makeQuota({ global: 100, perIp: 1 });
    const now = new Date('2026-11-19T05:00:00Z');
    const r = await quota.reserve('10.0.0.1', now);
    await assert.rejects(quota.reserve('10.0.0.1', now));
    await quota.release(r);
    await assert.doesNotReject(quota.reserve('10.0.0.1', now));
  });

  test('kuota reset pada hari berikutnya (zona Asia/Jakarta)', async () => {
    const { quota } = makeQuota({ global: 100, perIp: 1 });
    await quota.reserve('10.0.0.1', new Date('2026-11-19T05:00:00Z'));
    await assert.rejects(quota.reserve('10.0.0.1', new Date('2026-11-19T10:00:00Z')));
    await assert.doesNotReject(quota.reserve('10.0.0.1', new Date('2026-11-20T05:00:00Z')));
  });

  test('IP tidak disimpan mentah di penyimpanan kuota', async () => {
    const { quota, store } = makeQuota({ global: 100, perIp: 5 });
    const now = new Date('2026-11-19T05:00:00Z');
    await quota.reserve('203.0.113.77', now);
    const hashed = quota.hashIp('203.0.113.77');
    assert.notEqual(hashed, '203.0.113.77');
    assert.equal(await store.incrementCounter(`quota:ip:${hashed}:${quotaDay(now)}`, 60), 2);
  });
});

describe('QuotaService (rate limit per menit)', () => {
  test('membatasi jumlah permintaan per IP dalam satu menit → RATE_LIMITED', async () => {
    const { quota } = makeQuota({ global: 100, perIp: 100, perIpPerMinute: 2 });
    const now = new Date('2026-11-19T05:00:10Z');
    await quota.checkRateLimit('10.0.0.1', now);
    await quota.checkRateLimit('10.0.0.1', now);
    await assert.rejects(quota.checkRateLimit('10.0.0.1', now), expectCode(ERROR_CODES.RATE_LIMITED));
    // Menit berikutnya reset.
    await assert.doesNotReject(quota.checkRateLimit('10.0.0.1', new Date('2026-11-19T05:01:10Z')));
  });
});

describe('QuotaService (fail-closed)', () => {
  const brokenStore: Store = {
    async incrementCounter() {
      throw new Error('redis down: rahasia-internal');
    },
    async decrementCounter() {
      throw new Error('redis down');
    },
    async insertEvent() {},
    async insertUsage() {},
    async isSuccessfulAnalysis() {
      return false;
    },
    async usageSummary() {
      throw new Error('tidak dipakai');
    },
    async eventCounts() {
      return [];
    },
    async close() {},
  };

  test('penyimpanan mati → reserve DITOLAK 503, tanpa membocorkan detail error', async () => {
    const quota = new QuotaService(brokenStore, { global: 10, perIp: 3, perIpPerMinute: 5 }, 'x'.repeat(32));
    await assert.rejects(quota.reserve('10.0.0.1'), (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 503);
      assert.equal(err.code, ERROR_CODES.SERVICE_UNAVAILABLE);
      assert.ok(!err.message.includes('rahasia-internal'));
      return true;
    });
  });

  test('penyimpanan mati → rate limit juga DITOLAK (tidak lolos diam-diam)', async () => {
    const quota = new QuotaService(brokenStore, { global: 10, perIp: 3, perIpPerMinute: 5 }, 'x'.repeat(32));
    await assert.rejects(quota.checkRateLimit('10.0.0.1'), expectCode(ERROR_CODES.SERVICE_UNAVAILABLE));
  });
});
