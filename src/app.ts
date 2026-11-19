import express, { type NextFunction, type Request, type Response } from 'express';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from './config.js';
import { errorHandler, requestId, sendSuccess } from './http/envelope.js';
import { ERROR_CODES, AppError } from './http/errors.js';
import type { LlmProvider } from './llm/types.js';
import { createAnalysesRouter } from './routes/analyses.js';
import { createEventsRouter } from './routes/events.js';
import { createGoRouter } from './routes/go.js';
import { createTurnstileVerifier, noopCaptcha, type CaptchaVerifier } from './services/captcha.js';
import { QuotaService, loadOrCreateIpSecret } from './services/quota.js';
import type { Store } from './services/store.js';

export interface AppDeps {
  config: AppConfig;
  store: Store;
  llm: LlmProvider;
  captcha?: CaptchaVerifier;
}

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/**
 * Content-Security-Policy. Tanpa inline script/style; hanya asal sendiri dan Turnstile.
 * frame-ancestors 'none' mencegah clickjacking (X-Frame-Options tetap untuk browser lama).
 */
export function buildCsp(turnstileEnabled: boolean): string {
  const scriptSrc = turnstileEnabled ? `'self' ${TURNSTILE_ORIGIN}` : "'self'";
  const frameSrc = turnstileEnabled ? TURNSTILE_ORIGIN : "'none'";
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    `frame-src ${frameSrc}`,
    "object-src 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Header keamanan dasar. Tanpa CORS: frontend dan API berada di origin yang sama. */
function securityHeaders(turnstileEnabled: boolean) {
  const csp = buildCsp(turnstileEnabled);
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    );
    if (req.path.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
    next();
  };
}

export function createApp(deps: AppDeps): express.Express {
  const { config } = deps;
  const app = express();
  app.disable('x-powered-by');
  // Di Vercel, satu proxy tepercaya di depan function: ambil IP klien dari X-Forwarded-For.
  // Tanpa ini, semua pengguna terlihat sebagai IP yang sama dan kuota per IP tidak berarti.
  // Lokal: jangan percaya header apa pun.
  app.set('trust proxy', config.isVercel ? 1 : false);

  const quota = new QuotaService(
    deps.store,
    { global: config.quota.global, perIp: config.quota.perIp, perIpPerMinute: config.quota.perIpPerMinute },
    config.ipHashSecret ?? loadOrCreateIpSecret(config.dataDir),
  );

  const captchaEnabled = config.captcha.provider === 'turnstile';
  const captcha: CaptchaVerifier =
    deps.captcha ??
    (config.captcha.provider === 'turnstile'
      ? createTurnstileVerifier(config.captcha.secretKey)
      : noopCaptcha);

  app.use(requestId);
  app.use(securityHeaders(captchaEnabled));

  app.get('/api/health', (_req, res) => {
    sendSuccess(res, 200, 'OK', {
      status: 'ok',
      llm: { provider: deps.llm.name, model: deps.llm.model },
    });
  });

  // Konfigurasi publik untuk frontend. Site key Turnstile memang publik; secret tidak pernah dikirim.
  app.get('/api/config', (_req, res) => {
    sendSuccess(res, 200, 'OK', {
      turnstileSiteKey: config.captcha.provider === 'turnstile' ? config.captcha.siteKey : null,
    });
  });

  app.use(
    '/api',
    createAnalysesRouter({
      config,
      llm: deps.llm,
      store: deps.store,
      quota,
      captcha,
    }),
  );
  app.use('/api', createEventsRouter(deps.store));
  app.use(createGoRouter(deps.store));

  app.use(express.static(PUBLIC_DIR, { index: 'index.html', dotfiles: 'ignore', maxAge: 0 }));

  // Rute API tidak dikenal → 404 dalam envelope, bukan halaman HTML.
  app.use('/api', (_req, _res, next) => {
    next(new AppError(404, ERROR_CODES.NOT_FOUND, 'Endpoint tidak ditemukan.'));
  });

  app.use(errorHandler);
  return app;
}
