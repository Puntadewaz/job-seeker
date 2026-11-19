import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createTurnstileVerifier, TURNSTILE_SITEVERIFY_URL } from '../src/services/captcha.js';
import { createRedisStore, StoreUnavailableError, UpstashClient } from '../src/services/redis-store.js';
import { AppError, ERROR_CODES } from '../src/http/errors.js';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { createStubProvider } from '../src/llm/stub.js';
import { STUB_RESPONSE } from '../src/llm/stub-response.js';
import type { LlmProvider } from '../src/llm/types.js';
import { openSqliteStore, type Store } from '../src/services/store.js';
import { readFixture, tempDir } from './helpers.js';

type FetchCall = { url: string; init: RequestInit };

function fakeFetch(respond: (call: FetchCall) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('konfigurasi produksi (Vercel) fail-fast', () => {
  const base = { VERCEL: '1', DEEPSEEK_API_KEY: 'sk-test', IP_HASH_SECRET: 'x'.repeat(32) };
  const turnstile = { TURNSTILE_SITE_KEY: 's', TURNSTILE_SECRET_KEY: 'k' };
  const redis = { UPSTASH_REDIS_REST_URL: 'https://r.example.com', UPSTASH_REDIS_REST_TOKEN: 't' };

  test('menolak start tanpa Redis (tidak boleh SQLite di Vercel)', () => {
    assert.throws(() => loadConfig({ ...base, ...turnstile }), /UPSTASH_REDIS_REST_URL/);
  });

  test('menolak start tanpa captcha', () => {
    assert.throws(() => loadConfig({ ...base, ...redis }), /TURNSTILE_SITE_KEY/);
  });

  test('menolak start tanpa IP_HASH_SECRET', () => {
    const { IP_HASH_SECRET: _omit, ...noSecret } = base;
    assert.throws(() => loadConfig({ ...noSecret, ...redis, ...turnstile }), /IP_HASH_SECRET/);
  });

  test('lengkap → storage redis, captcha turnstile, percaya proxy', () => {
    const cfg = loadConfig({ ...base, ...redis, ...turnstile });
    assert.equal(cfg.storage.kind, 'redis');
    assert.equal(cfg.captcha.provider, 'turnstile');
    assert.equal(cfg.isVercel, true);
  });

  test('pasangan Upstash / Turnstile harus lengkap', () => {
    assert.throws(() => loadConfig({ DEEPSEEK_API_KEY: 'sk', UPSTASH_REDIS_REST_URL: 'https://r.example.com' }), /harus diisi berdua/);
    assert.throws(() => loadConfig({ DEEPSEEK_API_KEY: 'sk', TURNSTILE_SITE_KEY: 's' }), /harus diisi berdua/);
  });

  test('lokal tanpa Redis/Turnstile → SQLite dan captcha off (tidak percaya proxy)', () => {
    const cfg = loadConfig({ DEEPSEEK_API_KEY: 'sk', DATA_DIR: '/tmp/x' });
    assert.equal(cfg.storage.kind, 'sqlite');
    assert.equal(cfg.captcha.provider, 'off');
    assert.equal(cfg.isVercel, false);
  });
});

describe('Turnstile (verifikasi server-side)', () => {
  test('success=true → lolos, dan request memakai secret + response saja (tanpa IP)', async () => {
    const f = fakeFetch(() => json({ success: true }));
    const verifier = createTurnstileVerifier('secret-123', { fetchImpl: f.impl });
    assert.equal(await verifier.verify('token-abc'), true);
    assert.equal(f.calls[0]?.url, TURNSTILE_SITEVERIFY_URL);
    const body = String(f.calls[0]?.init.body);
    assert.match(body, /secret=secret-123/);
    assert.match(body, /response=token-abc/);
    assert.doesNotMatch(body, /remoteip/);
  });

  test('success=false → ditolak', async () => {
    const verifier = createTurnstileVerifier('s', { fetchImpl: fakeFetch(() => json({ success: false })).impl });
    assert.equal(await verifier.verify('t'), false);
  });

  test('token kosong/terlalu panjang → ditolak tanpa memanggil Cloudflare', async () => {
    const f = fakeFetch(() => json({ success: true }));
    const verifier = createTurnstileVerifier('s', { fetchImpl: f.impl });
    assert.equal(await verifier.verify(undefined), false);
    assert.equal(await verifier.verify(''), false);
    assert.equal(await verifier.verify('x'.repeat(3000)), false);
    assert.equal(f.calls.length, 0);
  });

  test('jaringan gagal / HTTP error / respons rusak → fail-closed (ditolak)', async () => {
    const throwing = createTurnstileVerifier('s', {
      fetchImpl: (async () => {
        throw new Error('network');
      }) as typeof fetch,
    });
    assert.equal(await throwing.verify('t'), false);
    const http500 = createTurnstileVerifier('s', { fetchImpl: fakeFetch(() => new Response('x', { status: 500 })).impl });
    assert.equal(await http500.verify('t'), false);
    const garbage = createTurnstileVerifier('s', { fetchImpl: fakeFetch(() => new Response('<html>', { status: 200 })).impl });
    assert.equal(await garbage.verify('t'), false);
  });
});

describe('Upstash Redis (klien dan store)', () => {
  test('perintah dikirim sebagai array JSON dengan bearer token', async () => {
    const f = fakeFetch(() => json({ result: 1 }));
    const client = new UpstashClient('https://r.example.com', 'tok', { fetchImpl: f.impl });
    assert.equal(await client.command(['INCR', 'k']), 1);
    assert.equal(f.calls[0]?.url, 'https://r.example.com');
    assert.equal((f.calls[0]?.init.headers as Record<string, string>).authorization, 'Bearer tok');
    assert.equal(f.calls[0]?.init.body, JSON.stringify(['INCR', 'k']));
  });

  test('HTTP error / field error → StoreUnavailableError (503), tanpa detail', async () => {
    const http = new UpstashClient('https://r.example.com', 'tok', {
      fetchImpl: fakeFetch(() => new Response('unauthorized', { status: 401 })).impl,
    });
    await assert.rejects(http.command(['GET', 'k']), (err: unknown) => {
      assert.ok(err instanceof StoreUnavailableError && err instanceof AppError);
      assert.equal(err.status, 503);
      assert.equal(err.code, ERROR_CODES.SERVICE_UNAVAILABLE);
      assert.ok(!err.message.includes('tok'));
      return true;
    });
    const errField = new UpstashClient('https://r.example.com', 'tok', {
      fetchImpl: fakeFetch(() => json({ error: 'ERR wrong type' })).impl,
    });
    await assert.rejects(errField.command(['GET', 'k']), StoreUnavailableError);
  });

  test('timeout / jaringan putus → StoreUnavailableError', async () => {
    const client = new UpstashClient('https://r.example.com', 'tok', {
      fetchImpl: (async () => {
        throw new Error('aborted');
      }) as typeof fetch,
    });
    await assert.rejects(client.command(['INCR', 'k']), StoreUnavailableError);
  });

  test('incrementCounter memanggil INCR lalu EXPIRE; isSuccessfulAnalysis memakai GET', async () => {
    const replies: unknown[] = [2, 1, 'x', null];
    const f = fakeFetch(() => json({ result: replies.shift() }));
    const store = createRedisStore(new UpstashClient('https://r.example.com', 'tok', { fetchImpl: f.impl }));
    assert.equal(await store.incrementCounter('quota:global:2026-11-19', 172800), 2);
    assert.deepEqual(JSON.parse(String(f.calls[0]?.init.body)), ['INCR', 'quota:global:2026-11-19']);
    assert.deepEqual(JSON.parse(String(f.calls[1]?.init.body)), ['EXPIRE', 'quota:global:2026-11-19', 172800]);
    assert.equal(await store.isSuccessfulAnalysis('00000000-0000-4000-8000-000000000000'), true);
    assert.equal(await store.isSuccessfulAnalysis('00000000-0000-4000-8000-000000000000'), false);
  });

  test('Redis mati saat insertUsage ok → error 503 (ditangani pemanggil sebagai best-effort)', async () => {
    const store = createRedisStore(
      new UpstashClient('https://r.example.com', 'tok', { fetchImpl: fakeFetch(() => new Response('', { status: 503 })).impl }),
    );
    await assert.rejects(
      store.insertUsage({ analysisId: 'a', provider: 'p', model: 'm', tokensIn: 1, tokensOut: 1, latencyMs: 1, status: 'ok' }),
      StoreUnavailableError,
    );
  });
});

// ---------- Integrasi HTTP ----------

async function startApp(opts: {
  env?: Record<string, string>;
  store?: Store;
  captcha?: { verify(token: string | undefined): Promise<boolean> };
  llm?: LlmProvider;
}) {
  const dataDir = tempDir();
  const config = loadConfig({
    LLM_PROVIDER: 'stub',
    DATA_DIR: dataDir,
    QUOTA_GLOBAL_DAILY: '100',
    QUOTA_PER_IP_DAILY: '10',
    RATE_LIMIT_PER_MINUTE: '1000',
    ...opts.env,
  });
  const store = opts.store ?? openSqliteStore(dataDir);
  let llmCalls = 0;
  const base = opts.llm ?? createStubProvider({ fixedResponse: STUB_RESPONSE });
  const llm: LlmProvider = {
    name: base.name,
    model: base.model,
    complete: (req) => {
      llmCalls += 1;
      return base.complete(req);
    },
  };
  const app = createApp({ config, store, llm, captcha: opts.captcha });
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    llmCalls: () => llmCalls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function postCv(baseUrl: string, captchaToken?: string) {
  const form = new FormData();
  form.append('cv', new Blob([new Uint8Array(await readFixture('cv1-junior-web.pdf'))]), 'cv.pdf');
  form.append('consent', 'true');
  if (captchaToken !== undefined) form.append('captchaToken', captchaToken);
  return fetch(`${baseUrl}/api/analyses`, { method: 'POST', body: form });
}

describe('HTTP: captcha, Redis, rate limit, header', () => {
  test('captcha gagal → 403 CAPTCHA_REQUIRED dan LLM TIDAK dipanggil', async () => {
    const h = await startApp({ captcha: { verify: async () => false } });
    try {
      const res = await postCv(h.baseUrl, 'bad-token');
      assert.equal(res.status, 403);
      assert.equal(((await res.json()) as { code: string }).code, ERROR_CODES.CAPTCHA_REQUIRED);
      assert.equal(h.llmCalls(), 0);
    } finally {
      await h.close();
    }
  });

  test('captcha dikirim ke verifier dengan token dari klien', async () => {
    const seen: Array<string | undefined> = [];
    const h = await startApp({
      captcha: {
        verify: async (t) => {
          seen.push(t);
          return true;
        },
      },
    });
    try {
      const res = await postCv(h.baseUrl, 'tok-123');
      assert.equal(res.status, 201);
      assert.deepEqual(seen, ['tok-123']);
    } finally {
      await h.close();
    }
  });

  test('penyimpanan (Redis) mati → 503 SERVICE_UNAVAILABLE, LLM TIDAK dipanggil, pesan generik', async () => {
    const down: Store = {
      ...openSqliteStore(tempDir()),
      async incrementCounter() {
        throw new StoreUnavailableError();
      },
    };
    const h = await startApp({ store: down });
    try {
      const res = await postCv(h.baseUrl);
      assert.equal(res.status, 503);
      const body = (await res.json()) as { code: string; message: string };
      assert.equal(body.code, ERROR_CODES.SERVICE_UNAVAILABLE);
      assert.equal(h.llmCalls(), 0);
      assert.doesNotMatch(body.message, /redis|upstash|token/i);
    } finally {
      await h.close();
    }
  });

  test('rate limit per menit → 429 RATE_LIMITED pada permintaan ke-2', async () => {
    const h = await startApp({ env: { RATE_LIMIT_PER_MINUTE: '1', QUOTA_PER_IP_DAILY: '50' } });
    try {
      assert.equal((await postCv(h.baseUrl)).status, 201);
      const second = await postCv(h.baseUrl);
      assert.equal(second.status, 429);
      assert.equal(((await second.json()) as { code: string }).code, ERROR_CODES.RATE_LIMITED);
    } finally {
      await h.close();
    }
  });

  test('/api/config hanya memuat site key publik, tidak pernah secret', async () => {
    const off = await startApp({});
    try {
      const body = (await (await fetch(`${off.baseUrl}/api/config`)).json()) as { data: { turnstileSiteKey: unknown } };
      assert.equal(body.data.turnstileSiteKey, null);
    } finally {
      await off.close();
    }
    const on = await startApp({
      env: { TURNSTILE_SITE_KEY: 'site-public-123', TURNSTILE_SECRET_KEY: 'SECRET-DO-NOT-LEAK-999' },
      captcha: { verify: async () => true },
    });
    try {
      const res = await fetch(`${on.baseUrl}/api/config`);
      const text = await res.text();
      assert.match(text, /site-public-123/);
      assert.doesNotMatch(text, /SECRET-DO-NOT-LEAK/);
    } finally {
      await on.close();
    }
  });

  test('header keamanan: HSTS, Permissions-Policy, CSP ketat, dan no-store untuk API', async () => {
    const h = await startApp({});
    try {
      const res = await fetch(`${h.baseUrl}/api/health`);
      assert.match(res.headers.get('strict-transport-security') ?? '', /max-age=\d{8,}/);
      assert.match(res.headers.get('permissions-policy') ?? '', /camera=\(\)/);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const csp = res.headers.get('content-security-policy') ?? '';
      assert.match(csp, /frame-ancestors 'none'/);
      assert.match(csp, /object-src 'none'/);
      assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    } finally {
      await h.close();
    }
  });
});
