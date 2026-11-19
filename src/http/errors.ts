/**
 * Kode error machine-readable. Frontend memetakan kode ke pesan manusiawi,
 * sehingga frontend tidak perlu mem-parsing string pesan.
 */
export const ERROR_CODES = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  CONSENT_REQUIRED: 'CONSENT_REQUIRED',
  FILE_MISSING: 'FILE_MISSING',
  FILE_TYPE_UNSUPPORTED: 'FILE_TYPE_UNSUPPORTED',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  PDF_TOO_MANY_PAGES: 'PDF_TOO_MANY_PAGES',
  CV_UNREADABLE: 'CV_UNREADABLE',
  CAPTCHA_REQUIRED: 'CAPTCHA_REQUIRED',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  RATE_LIMITED: 'RATE_LIMITED',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  NOT_FOUND: 'NOT_FOUND',
  LLM_UNAVAILABLE: 'LLM_UNAVAILABLE',
  LLM_OUTPUT_INVALID: 'LLM_OUTPUT_INVALID',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Error yang aman ditampilkan ke klien. Pesan tidak boleh memuat detail internal. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly errors?: Record<string, string[]>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
