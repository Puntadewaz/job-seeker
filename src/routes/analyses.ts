import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import type { AppConfig } from '../config.js';
import { AppError, ERROR_CODES } from '../http/errors.js';
import { sendSuccess } from '../http/envelope.js';
import type { LlmProvider } from '../llm/types.js';
import type { AnalysisOutput } from '../services/analysis.js';
import { runAnalysis } from '../services/analysis.js';
import type { CaptchaVerifier } from '../services/captcha.js';
import { DESTINATIONS, DESTINATION_LABELS, sanitizeRole } from '../services/job-links.js';
import { extractCvText } from '../services/cv-extract.js';
import type { QuotaService } from '../services/quota.js';
import type { Store } from '../services/store.js';

export interface AnalysesDeps {
  config: AppConfig;
  llm: LlmProvider;
  store: Store;
  quota: QuotaService;
  captcha: CaptchaVerifier;
}

const DISCLAIMER =
  'Hasil ini dibuat oleh AI sebagai bahan pertimbangan, bukan jaminan. Gaji adalah perkiraan kasar. Verifikasi sendiri sebelum mengambil keputusan.';

/**
 * POST /api/analyses — satu CV, satu panggilan LLM.
 * CV diproses di memori dan tidak pernah ditulis ke disk atau database.
 */
export function createAnalysesRouter(deps: AnalysesDeps): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.config.cv.maxUploadBytes, files: 1, fields: 5, fieldSize: 64 },
  }).single('cv');

  router.post('/analyses', upload, async (req, res) => {
    if (req.body?.consent !== 'true') {
      throw new AppError(400, ERROR_CODES.CONSENT_REQUIRED, 'Anda perlu menyetujui pemrosesan data sebelum analisis.');
    }
    if (!req.file) {
      throw new AppError(400, ERROR_CODES.FILE_MISSING, 'Pilih file CV terlebih dahulu.');
    }

    // Urutan: murah dulu. Rate limit (per IP, 1 menit) sebelum captcha agar bot tidak bisa
    // memaksa verifikasi captcha berulang tanpa batas. Captcha sebelum CV diproses dan sebelum LLM.
    const ip = req.ip ?? '';
    await deps.quota.checkRateLimit(ip);

    const captchaToken = typeof req.body?.captchaToken === 'string' ? req.body.captchaToken : undefined;
    if (!(await deps.captcha.verify(captchaToken))) {
      throw new AppError(403, ERROR_CODES.CAPTCHA_REQUIRED, 'Verifikasi keamanan gagal. Silakan coba lagi.');
    }

    // Ekstraksi dulu (murah). Kuota baru dipotong setelah CV valid dan siap dianalisis.
    const cv = await extractCvText(
      { originalname: req.file.originalname, buffer: req.file.buffer },
      { maxPages: deps.config.cv.maxPages, maxChars: deps.config.cv.maxChars },
    );

    const reservation = await deps.quota.reserve(ip);

    const analysisId = randomUUID();
    let run;
    try {
      await deps.store.insertEvent('cv_uploaded', analysisId, {
        format: cv.format,
        pages: cv.pages,
        truncated: cv.truncated,
      });

      run = await runAnalysis(cv.text, deps.llm, {
        maxOutputTokens: deps.config.llm.maxOutputTokens,
        timeoutMs: deps.config.llm.timeoutMs,
      });
    } catch (err) {
      // Analisis gagal: kuota dikembalikan agar kegagalan model tidak memakan jatah pengguna.
      await deps.quota.release(reservation);
      await recordBestEffort('usage_error', () =>
        deps.store.insertUsage({
          analysisId,
          provider: deps.llm.name,
          model: deps.llm.model,
          tokensIn: 0,
          tokensOut: 0,
          latencyMs: 0,
          status: 'error',
        }),
      );
      await recordBestEffort('analysis_failed', () =>
        deps.store.insertEvent('analysis_failed', analysisId, {
          code: err instanceof AppError ? err.code : ERROR_CODES.INTERNAL_ERROR,
        }),
      );
      throw err;
    }

    // Analisis sudah selesai dan token sudah ditagih: pencatatan gagal tidak boleh membatalkan hasil.
    await recordBestEffort('usage_ok', () =>
      deps.store.insertUsage({
        analysisId,
        provider: deps.llm.name,
        model: run.model,
        tokensIn: run.tokensIn,
        tokensOut: run.tokensOut,
        latencyMs: run.latencyMs,
        status: 'ok',
      }),
    );

    sendSuccess(
      res,
      201,
      'Analisis CV selesai.',
      buildResponse(analysisId, run.output, { truncated: cv.truncated, pages: cv.pages }),
    );
  });

  return router;
}

/** Pencatatan analitik yang gagal tidak boleh menggagalkan permintaan. Hanya nama kejadian yang di-log. */
async function recordBestEffort(what: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch {
    console.error(JSON.stringify({ level: 'warn', event: 'analytics_write_failed', what }));
  }
}

/**
 * Bentuk respons untuk klien. Link lowongan dibuat di sini, bukan oleh model.
 * `cv.truncated` wajib ditampilkan ke pengguna: bila true, model hanya menilai
 * bagian awal CV.
 */
export function buildResponse(
  analysisId: string,
  output: AnalysisOutput,
  cv: { truncated: boolean; pages: number | null },
) {
  return {
    analysisId,
    cv,
    evaluation: output.evaluation,
    roles: output.roles.map((role) => ({
      title: role.title,
      reason: role.reason,
      fit: role.fit,
      jobLinks: DESTINATIONS.map((destination) => ({
        destination,
        label: DESTINATION_LABELS[destination],
        href: `/go/${destination}?${new URLSearchParams({
          role: sanitizeRole(role.title),
          analysisId,
        }).toString()}`,
      })),
    })),
    certification: output.certification,
    salaryGrowth: output.salaryGrowth,
    salaryEstimate: { ...output.salaryEstimate, label: 'perkiraan kasar' },
    disclaimer: DISCLAIMER,
  };
}
