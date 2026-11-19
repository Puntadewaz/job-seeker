import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import { loadConfig } from '../src/config.js';
import { tempDir } from './helpers.js';

// Entry Vercel dimuat sekali per proses tes (modul singleton), jadi env diset sebelum import.
const dataDir = tempDir();
process.env.VERCEL = '1';
process.env.LLM_PROVIDER = 'stub';
process.env.DATA_DIR = dataDir;
process.env.IP_HASH_SECRET = 'x'.repeat(32);
// Vercel mewajibkan penyimpanan durable dan captcha. Tes ini tidak memanggil Redis/Turnstile.
process.env.UPSTASH_REDIS_REST_URL = 'https://example-redis.invalid';
process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
process.env.TURNSTILE_SITE_KEY = 'test-site-key';
process.env.TURNSTILE_SECRET_KEY = 'test-secret-key';

describe('entry Vercel (api/index.ts)', () => {
  let server: Server;
  let baseUrl: string;

  before(async () => {
    const mod = await import('../api/index.js');
    server = createServer(mod.default);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test('melayani health check dalam envelope', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { success: boolean; data: { status: string } };
    assert.equal(body.success, true);
    assert.equal(body.data.status, 'ok');
  });

  test('melayani halaman statis dari public/ lewat rewrite', async () => {
    const res = await fetch(`${baseUrl}/app.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') ?? '', /script-src 'self'/);
  });

  test('IP_HASH_SECRET dari env dipakai bila diset', () => {
    const config = loadConfig({ LLM_PROVIDER: 'stub', IP_HASH_SECRET: 'y'.repeat(32) });
    assert.equal(config.ipHashSecret, 'y'.repeat(32));
  });

  test('IP_HASH_SECRET yang terlalu pendek ditolak saat startup', () => {
    assert.throws(
      () => loadConfig({ LLM_PROVIDER: 'stub', IP_HASH_SECRET: 'pendek' }),
      /IP_HASH_SECRET/,
    );
  });
});
