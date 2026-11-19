import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { AppError, ERROR_CODES } from '../src/http/errors.js';
import { QuotaService, quotaDay } from '../src/services/quota.js';
import { openStore, type Store } from '../src/services/store.js';
import { tempDir } from './helpers.js';

const stores: Store[] = [];
after(() => stores.forEach((s) => s.close()));

function makeQuota(limits: { global: number; perIp: number }) {
  const dir = tempDir();
  const store = openStore(dir);
  stores.push(store);
  return { store, quota: new QuotaService(store, limits, 'test-secret') };
}

describe('QuotaService', () => {
  test('membatasi per IP dan memberi pesan yang jelas', () => {
    const { quota } = makeQuota({ global: 100, perIp: 2 });
    const now = new Date('2026-11-19T05:00:00Z');
    quota.reserve('10.0.0.1', now);
    quota.reserve('10.0.0.1', now);
    assert.throws(() => quota.reserve('10.0.0.1', now), (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.code, ERROR_CODES.QUOTA_EXCEEDED);
      assert.equal(err.status, 429);
      return true;
    });
    // IP lain tetap bisa.
    assert.doesNotThrow(() => quota.reserve('10.0.0.2', now));
  });

  test('batas global berlaku untuk semua IP', () => {
    const { quota } = makeQuota({ global: 2, perIp: 10 });
    const now = new Date('2026-11-19T05:00:00Z');
    quota.reserve('10.0.0.1', now);
    quota.reserve('10.0.0.2', now);
    assert.throws(() => quota.reserve('10.0.0.3', now), (err: unknown) => {
      assert.ok(err instanceof AppError && err.code === ERROR_CODES.QUOTA_EXCEEDED);
      return true;
    });
  });

  test('kuota reset pada hari berikutnya (zona Asia/Jakarta)', () => {
    const { quota } = makeQuota({ global: 100, perIp: 1 });
    quota.reserve('10.0.0.1', new Date('2026-11-19T05:00:00Z'));
    assert.throws(() => quota.reserve('10.0.0.1', new Date('2026-11-19T10:00:00Z')));
    assert.doesNotThrow(() => quota.reserve('10.0.0.1', new Date('2026-11-20T05:00:00Z')));
  });

  test('IP tidak disimpan mentah di penyimpanan kuota', () => {
    const { quota, store } = makeQuota({ global: 100, perIp: 5 });
    quota.reserve('203.0.113.77', new Date('2026-11-19T05:00:00Z'));
    const hashed = quota.hashIp('203.0.113.77');
    assert.notEqual(hashed, '203.0.113.77');
    assert.equal(store.getQuotaCount(`ip:${hashed}`, quotaDay(new Date('2026-11-19T05:00:00Z'))), 1);
  });
});
