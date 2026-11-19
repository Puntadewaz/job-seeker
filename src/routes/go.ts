import { Router } from 'express';
import { AppError, ERROR_CODES } from '../http/errors.js';
import { AnalysisIdSchema } from '../services/analytics.js';
import { buildSearchUrl, isDestination, sanitizeRole } from '../services/job-links.js';
import type { Store } from '../services/store.js';

/**
 * GET /go/:destination?role=...&analysisId=... — catat klik keluar lalu redirect.
 * Tujuan dibatasi allowlist (cegah open redirect). Redirect tetap jalan
 * walau analysisId tidak valid; hanya event-nya yang tidak dicatat.
 */
export function createGoRouter(store: Store): Router {
  const router = Router();

  router.get('/go/:destination', async (req, res) => {
    const destination = String(req.params.destination ?? '');
    if (!isDestination(destination)) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Tujuan tidak dikenal.');
    }

    const role = sanitizeRole(typeof req.query.role === 'string' ? req.query.role : '');
    if (!role) {
      throw new AppError(400, ERROR_CODES.VALIDATION_FAILED, 'Parameter role wajib diisi.');
    }

    const idParsed = AnalysisIdSchema.safeParse(req.query.analysisId);
    if (idParsed.success && (await store.isSuccessfulAnalysis(idParsed.data))) {
      await store.insertEvent('outbound_click', idParsed.data, { destination, role });
    }

    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, buildSearchUrl(destination, role));
  });

  return router;
}
