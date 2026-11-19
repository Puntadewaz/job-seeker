import express, { Router } from 'express';
import { AppError, ERROR_CODES } from '../http/errors.js';
import { sendSuccess } from '../http/envelope.js';
import { ClientEventSchema, splitEvent } from '../services/analytics.js';
import type { Store } from '../services/store.js';

/** POST /api/events — event dari klien. analysisId harus merujuk analisis yang sukses. */
export function createEventsRouter(store: Store): Router {
  const router = Router();

  router.post('/events', express.json({ limit: '2kb' }), async (req, res) => {
    const parsed = ClientEventSchema.safeParse(req.body);
    if (!parsed.success) {
      const errors: Record<string, string[]> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.join('.') || 'body';
        (errors[key] ??= []).push(issue.message);
      }
      throw new AppError(400, ERROR_CODES.VALIDATION_FAILED, 'Data event tidak valid.', errors);
    }

    const event = splitEvent(parsed.data);
    if (!(await store.isSuccessfulAnalysis(event.analysisId))) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Analisis tidak ditemukan.');
    }

    await store.insertEvent(event.name, event.analysisId, event.payload);
    sendSuccess(res, 201, 'Event tercatat.', null);
  });

  return router;
}
