import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { AppError, ERROR_CODES } from './errors.js';

export interface SuccessBody<T> {
  success: true;
  message: string;
  data: T;
  meta: Record<string, unknown>;
}

export interface ErrorBody {
  success: false;
  message: string;
  code: string;
  errors?: Record<string, string[]>;
  requestId: string;
}

export function sendSuccess<T>(
  res: Response,
  status: number,
  message: string,
  data: T,
  meta: Record<string, unknown> = {},
): void {
  const body: SuccessBody<T> = { success: true, message, data, meta };
  res.status(status).json(body);
}

/** Pasang requestId di setiap request; dipakai untuk korelasi log dan respons. */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.get('x-request-id');
  const id = incoming && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.locals.requestId = id;
  res.setHeader('x-request-id', id);
  next();
}

/**
 * Handler error terpusat. Tidak pernah membocorkan stack trace atau detail
 * internal ke klien; detail hanya masuk log server (tanpa isi CV).
 */
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const requestId = String(res.locals.requestId ?? 'unknown');

  let status = 500;
  let body: ErrorBody;

  if (err instanceof AppError) {
    status = err.status;
    body = {
      success: false,
      message: err.message,
      code: err.code,
      ...(err.errors ? { errors: err.errors } : {}),
      requestId,
    };
  } else if (isBodyTooLargeError(err)) {
    status = 413;
    body = {
      success: false,
      message: 'Ukuran permintaan melebihi batas.',
      code: ERROR_CODES.VALIDATION_FAILED,
      requestId,
    };
  } else if (isMulterLimitError(err)) {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    body = {
      success: false,
      message:
        status === 413
          ? 'Ukuran file melebihi batas.'
          : 'Permintaan upload tidak valid.',
      code: status === 413 ? ERROR_CODES.FILE_TOO_LARGE : ERROR_CODES.VALIDATION_FAILED,
      requestId,
    };
  } else {
    body = {
      success: false,
      message: 'Terjadi kesalahan di server. Silakan coba lagi.',
      code: ERROR_CODES.INTERNAL_ERROR,
      requestId,
    };
    // Log hanya nama error dan rute; jangan log body atau isi CV.
    const name = err instanceof Error ? err.name : 'UnknownError';
    console.error(JSON.stringify({ level: 'error', requestId, route: req.path, error: name }));
  }

  res.status(status).json(body);
}

/** Body JSON di atas limit express.json (mis. /api/events). Bukan error internal. */
function isBodyTooLargeError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { type?: unknown }).type === 'entity.too.large';
}

function isMulterLimitError(err: unknown): err is { code: string } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code: unknown }).code === 'string' &&
    (err as { code: string }).code.startsWith('LIMIT_')
  );
}
