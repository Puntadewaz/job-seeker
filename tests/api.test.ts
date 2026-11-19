import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { LlmError, type LlmProvider } from '../src/llm/types.js';
import { createStubProvider } from '../src/llm/stub.js';
import { STUB_RESPONSE } from '../src/llm/stub-response.js';
import { openSqliteStore, type Store } from '../src/services/store.js';
import { dbBytes, readFixture, tempDir } from './helpers.js';

interface Harness {
  baseUrl: string;
  store: Store;
  config: AppConfig;
  close: () => Promise<void>;
}

async function startHarness(opts: {
  env?: Record<string, string>;
  llm?: LlmProvider;
}): Promise<Harness> {
  const dataDir = tempDir();
  const config = loadConfig({
    LLM_PROVIDER: 'stub',
    DATA_DIR: dataDir,
    CV_MAX_UPLOAD_BYTES: '5000000',
    QUOTA_GLOBAL_DAILY: '100',
    QUOTA_PER_IP_DAILY: '10',
    RATE_LIMIT_PER_MINUTE: '1000',
    ...opts.env,
  });
  const store = openSqliteStore(dataDir);
  const llm = opts.llm ?? createStubProvider({ fixedResponse: STUB_RESPONSE });
  const app = createApp({ config, store, llm });
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    store,
    config,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          void store.close().then(() => resolve());
        });
      }),
  };
}

function cvForm(bytes: Buffer, filename: string, consent: string | null = 'true'): FormData {
  const form = new FormData();
  form.append('cv', new Blob([new Uint8Array(bytes)]), filename);
  if (consent !== null) form.append('consent', consent);
  return form;
}

async function postAnalysis(h: Harness, form: FormData): Promise<{ status: number; body: any }> {
  const res = await fetch(`${h.baseUrl}/api/analyses`, { method: 'POST', body: form });
  return { status: res.status, body: await res.json() };
}

async function postEvent(h: Harness, payload: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${h.baseUrl}/api/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

const FIXTURES = [
  { file: 'cv1-junior-web.pdf', name: 'cv.pdf' },
  { file: 'cv2-senior-data.pdf', name: 'cv.pdf' },
  { file: 'cv3-admin-weak.docx', name: 'cv.docx' },
  { file: 'cv4-accountant-docx.docx', name: 'cv.docx' },
  { file: 'cv5-marketing-pdf.pdf', name: 'cv.pdf' },
];

describe('API: analisis CV (provider stub)', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness({});
  });
  after(async () => {
    await h.close();
  });

  test('health check mengembalikan envelope sukses', async () => {
    const res = await fetch(`${h.baseUrl}/api/health`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.data.status, 'ok');
    assert.equal(body.data.llm.provider, 'stub');
  });

  test('menolak tanpa persetujuan pemrosesan data', async () => {
    const bytes = await readFixture('cv1-junior-web.pdf');
    const { status, body } = await postAnalysis(h, cvForm(bytes, 'cv.pdf', null));
    assert.equal(status, 400);
    assert.equal(body.success, false);
    assert.equal(body.code, 'CONSENT_REQUIRED');
    assert.ok(body.requestId);
  });

  test('menolak request tanpa file', async () => {
    const form = new FormData();
    form.append('consent', 'true');
    const { status, body } = await postAnalysis(h, form);
    assert.equal(status, 400);
    assert.equal(body.code, 'FILE_MISSING');
  });

  test('menolak format file yang tidak didukung', async () => {
    const bytes = Buffer.from('bukan dokumen');
    const { status, body } = await postAnalysis(h, cvForm(bytes, 'cv.png'));
    assert.equal(status, 415);
    assert.equal(body.code, 'FILE_TYPE_UNSUPPORTED');
  });

  test('menolak file di atas batas ukuran (413)', async () => {
    const small = await startHarness({ env: { CV_MAX_UPLOAD_BYTES: '1000' } });
    try {
      const bytes = await readFixture('cv2-senior-data.pdf');
      const { status, body } = await postAnalysis(small, cvForm(bytes, 'cv.pdf'));
      assert.equal(status, 413);
      assert.equal(body.code, 'FILE_TOO_LARGE');
    } finally {
      await small.close();
    }
  });

  for (const fixture of FIXTURES) {
    test(`menganalisis ${fixture.file} dan mengembalikan kontrak lengkap`, async () => {
      const bytes = await readFixture(fixture.file);
      const { status, body } = await postAnalysis(h, cvForm(bytes, fixture.name));
      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.success, true);
      assert.match(body.data.analysisId, /^[0-9a-f-]{36}$/);

      const d = body.data;
      assert.ok(['sudah_baik', 'perlu_perbaikan', 'perlu_perbaikan_besar'].includes(d.evaluation.verdict));
      assert.ok(d.roles.length >= 1 && d.roles.length <= 3);
      for (const role of d.roles) {
        assert.deepEqual(
          role.jobLinks.map((l: { destination: string }) => l.destination),
          ['jobstreet', 'glints', 'linkedin'],
        );
        for (const link of role.jobLinks) {
          // Link keluar selalu lewat /go agar klik tercatat; URL pihak ketiga dibuat server.
          assert.match(link.href, /^\/go\/(jobstreet|glints|linkedin)\?/);
        }
      }
      assert.equal(d.salaryEstimate.label, 'perkiraan kasar');
      assert.equal(d.salaryEstimate.currency, 'IDR');
      assert.ok(d.salaryEstimate.min <= d.salaryEstimate.max);
    });
  }

  test('respons dan database tidak memuat isi CV (UU PDP: CV tidak disimpan)', async () => {
    const bytes = await readFixture('cv1-junior-web.pdf');
    const { body } = await postAnalysis(h, cvForm(bytes, 'cv.pdf'));
    assert.equal(JSON.stringify(body).includes('Contoh Pratama'), false);
    assert.equal(dbBytes(h.config.dataDir).includes('Contoh Pratama'), false);
    assert.equal(dbBytes(h.config.dataDir).includes('contoh.pratama@example.com'), false);
  });

  test('usage token tercatat per analisis dan dapat diringkas', async () => {
    const summary = await h.store.usageSummary();
    assert.ok(summary.analysesOk >= FIXTURES.length, 'minimal jumlah CV contoh');
    assert.ok(summary.avgTokensIn > 0);
    assert.ok(summary.avgTokensOut > 0);
  });

  test('event cv_uploaded tercatat server-side', async () => {
    const counts = Object.fromEntries((await h.store.eventCounts()).map((r) => [r.name, r.count]));
    assert.ok((counts.cv_uploaded ?? 0) >= FIXTURES.length);
  });

  test('event dari klien: result_viewed, section_rated, followup_submitted', async () => {
    const bytes = await readFixture('cv4-accountant-docx.docx');
    const { body } = await postAnalysis(h, cvForm(bytes, 'cv.docx'));
    const analysisId = body.data.analysisId as string;

    assert.equal((await postEvent(h, { name: 'result_viewed', analysisId })).status, 201);
    assert.equal(
      (await postEvent(h, { name: 'section_rated', analysisId, section: 'roles', rating: 'up' })).status,
      201,
    );
    assert.equal(
      (await postEvent(h, { name: 'followup_submitted', analysisId, applied: true, interviewed: false })).status,
      201,
    );
    assert.equal(
      (await postEvent(h, { name: 'followup_submitted', analysisId, applied: false, interviewed: null })).status,
      201,
    );
  });

  test('event ditolak bila data tidak valid', async () => {
    const analysisId = '6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    const cases: unknown[] = [
      { name: 'tidak_dikenal', analysisId },
      { name: 'section_rated', analysisId, section: 'semua', rating: 'up' },
      { name: 'section_rated', analysisId, section: 'roles', rating: 'mantap' },
      { name: 'followup_submitted', analysisId, applied: false, interviewed: true },
      { name: 'result_viewed', analysisId: 'bukan-uuid' },
    ];
    for (const payload of cases) {
      const { status, body } = await postEvent(h, payload);
      assert.equal(status, 400, JSON.stringify(payload));
      assert.equal(body.code, 'VALIDATION_FAILED');
    }
  });

  test('event dengan analysisId yang tidak pernah sukses ditolak (404)', async () => {
    const { status, body } = await postEvent(h, {
      name: 'result_viewed',
      analysisId: '00000000-0000-4000-8000-000000000000',
    });
    assert.equal(status, 404);
    assert.equal(body.code, 'NOT_FOUND');
  });

  test('klik keluar dicatat lalu redirect ke URL pencarian (allowlist)', async () => {
    const bytes = await readFixture('cv1-junior-web.pdf');
    const { body } = await postAnalysis(h, cvForm(bytes, 'cv.pdf'));
    const analysisId = body.data.analysisId as string;
    const href = body.data.roles[0].jobLinks[1].href as string; // glints

    const before = (await h.store.eventCounts()).find((r) => r.name === 'outbound_click')?.count ?? 0;
    const res = await fetch(`${h.baseUrl}${href}`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.match(res.headers.get('location') ?? '', /^https:\/\/glints\.com\//);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    const after = (await h.store.eventCounts()).find((r) => r.name === 'outbound_click')?.count ?? 0;
    assert.equal(after, before + 1);
    assert.ok(analysisId);
  });

  test('/go menolak tujuan di luar allowlist (anti open redirect) dan role kosong', async () => {
    const evil = await fetch(`${h.baseUrl}/go/https%3A%2F%2Fevil.example?role=x`, { redirect: 'manual' });
    assert.equal(evil.status, 404);
    const noRole = await fetch(`${h.baseUrl}/go/glints`, { redirect: 'manual' });
    assert.equal(noRole.status, 400);
  });

  test('route API tidak dikenal mengembalikan envelope 404, bukan HTML', async () => {
    const res = await fetch(`${h.baseUrl}/api/tidak-ada`);
    const body = await res.json();
    assert.equal(res.status, 404);
    assert.equal(body.code, 'NOT_FOUND');
  });

  test('header keamanan dasar dikirim', async () => {
    const res = await fetch(`${h.baseUrl}/api/health`);
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null);
  });
});

describe('API: kegagalan dan kuota', () => {
  test('kuota per IP habis → 429 QUOTA_EXCEEDED', async () => {
    const h = await startHarness({ env: { QUOTA_PER_IP_DAILY: '2' } });
    try {
      const bytes = await readFixture('cv1-junior-web.pdf');
      assert.equal((await postAnalysis(h, cvForm(bytes, 'cv.pdf'))).status, 201);
      assert.equal((await postAnalysis(h, cvForm(bytes, 'cv.pdf'))).status, 201);
      const { status, body } = await postAnalysis(h, cvForm(bytes, 'cv.pdf'));
      assert.equal(status, 429);
      assert.equal(body.code, 'QUOTA_EXCEEDED');
    } finally {
      await h.close();
    }
  });

  test('CV tidak valid tidak memotong kuota', async () => {
    const h = await startHarness({ env: { QUOTA_PER_IP_DAILY: '1' } });
    try {
      const bad = await postAnalysis(h, cvForm(Buffer.from('teks'), 'cv.pdf'));
      assert.equal(bad.status, 415);
      const bytes = await readFixture('cv1-junior-web.pdf');
      assert.equal((await postAnalysis(h, cvForm(bytes, 'cv.pdf'))).status, 201);
    } finally {
      await h.close();
    }
  });

  test('LLM timeout → 503 LLM_UNAVAILABLE dan usage error tercatat', async () => {
    const llm: LlmProvider = {
      name: 'fake',
      model: 'fake',
      async complete() {
        throw new LlmError('timeout', 'lambat');
      },
    };
    const h = await startHarness({ llm });
    try {
      const bytes = await readFixture('cv1-junior-web.pdf');
      const { status, body } = await postAnalysis(h, cvForm(bytes, 'cv.pdf'));
      assert.equal(status, 503);
      assert.equal(body.code, 'LLM_UNAVAILABLE');
      assert.equal((await h.store.usageSummary()).analysesError, 1);
    } finally {
      await h.close();
    }
  });

  test('LLM mengembalikan output rusak → 502 LLM_OUTPUT_INVALID', async () => {
    const llm: LlmProvider = {
      name: 'fake',
      model: 'fake',
      async complete() {
        return { text: 'bukan json', tokensIn: 10, tokensOut: 3, model: 'fake' };
      },
    };
    const h = await startHarness({ llm });
    try {
      const bytes = await readFixture('cv1-junior-web.pdf');
      const { status, body } = await postAnalysis(h, cvForm(bytes, 'cv.pdf'));
      assert.equal(status, 502);
      assert.equal(body.code, 'LLM_OUTPUT_INVALID');
    } finally {
      await h.close();
    }
  });

  test('error tak terduga → 500 tanpa stack trace atau detail internal', async () => {
    const llm: LlmProvider = {
      name: 'fake',
      model: 'fake',
      async complete() {
        throw new Error('rahasia internal: postgres://user:pass@db');
      },
    };
    const h = await startHarness({ llm });
    try {
      const bytes = await readFixture('cv1-junior-web.pdf');
      const res = await fetch(`${h.baseUrl}/api/analyses`, { method: 'POST', body: cvForm(bytes, 'cv.pdf') });
      const text = await res.text();
      assert.equal(res.status, 500);
      assert.equal(text.includes('rahasia internal'), false);
      assert.equal(text.includes('at '), false);
      const body = JSON.parse(text);
      assert.equal(body.code, 'INTERNAL_ERROR');
      assert.ok(body.requestId);
    } finally {
      await h.close();
    }
  });
});

describe('API: kuota dikembalikan saat analisis gagal, CV terpotong ditandai', () => {
  test('LLM gagal tidak memotong kuota: percobaan berikutnya tidak kena 429', async () => {
    let fail = true;
    const llm: LlmProvider = {
      name: 'fake',
      model: 'fake',
      async complete() {
        if (fail) throw new LlmError('upstream', 'gagal');
        return { text: STUB_RESPONSE, tokensIn: 10, tokensOut: 10, model: 'fake' };
      },
    };
    const h = await startHarness({ llm, env: { QUOTA_PER_IP_DAILY: '1' } });
    try {
      const bytes = await readFixture('cv1-junior-web.pdf');
      assert.equal((await postAnalysis(h, cvForm(bytes, 'cv.pdf'))).status, 503);
      assert.equal((await postAnalysis(h, cvForm(bytes, 'cv.pdf'))).status, 503);
      fail = false;
      assert.equal((await postAnalysis(h, cvForm(bytes, 'cv.pdf'))).status, 201);
      // Sekarang kuota (1) memang sudah terpakai oleh analisis yang sukses.
      assert.equal((await postAnalysis(h, cvForm(bytes, 'cv.pdf'))).status, 429);
    } finally {
      await h.close();
    }
  });

  test('CV yang dipotong menandai cv.truncated=true di respons', async () => {
    const h = await startHarness({ env: { CV_MAX_CHARS: '400' } });
    try {
      const bytes = await readFixture('cv2-senior-data.pdf');
      const { status, body } = await postAnalysis(h, cvForm(bytes, 'cv.pdf'));
      assert.equal(status, 201);
      assert.equal(body.data.cv.truncated, true);
    } finally {
      await h.close();
    }
  });

  test('CV penuh tidak ditandai terpotong', async () => {
    const h = await startHarness({});
    try {
      const bytes = await readFixture('cv1-junior-web.pdf');
      const { body } = await postAnalysis(h, cvForm(bytes, 'cv.pdf'));
      assert.equal(body.data.cv.truncated, false);
    } finally {
      await h.close();
    }
  });

  test('body event terlalu besar → 413 dalam envelope, bukan 500', async () => {
    const h = await startHarness({});
    try {
      const res = await fetch(`${h.baseUrl}/api/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'result_viewed', analysisId: 'x'.repeat(4000) }),
      });
      const body = await res.json();
      assert.equal(res.status, 413);
      assert.equal(body.success, false);
      assert.equal(body.code, 'VALIDATION_FAILED');
    } finally {
      await h.close();
    }
  });
});
