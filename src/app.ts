import express, { type NextFunction, type Request, type Response } from 'express';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from './config.js';
import { errorHandler, requestId, sendSuccess } from './http/envelope.js';
import { ERROR_CODES, AppError } from './http/errors.js';
import type { LlmProvider } from './llm/types.js';
import { createAnalysesRouter } from './routes/analyses.js';
import { createEventsRouter } from './routes/events.js';
import { createGoRouter } from './routes/go.js';
import { noopCaptcha, type CaptchaVerifier } from './services/captcha.js';
import { QuotaService, loadOrCreateIpSecret } from './services/quota.js';
import type { Store } from './services/store.js';

export interface AppDeps {
  config: AppConfig;
  store: Store;
  llm: LlmProvider;
  captcha?: CaptchaVerifier;
}

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

/** Header keamanan dasar. Tanpa CORS: frontend dan API berada di origin yang sama. */
function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
}

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // Jangan percaya X-Forwarded-For kecuali proxy tepercaya dikonfigurasi.
  app.set('trust proxy', false);

  const quota = new QuotaService(
    deps.store,
    { global: deps.config.quota.global, perIp: deps.config.quota.perIp },
    loadOrCreateIpSecret(deps.config.dataDir),
  );

  app.use(requestId);
  app.use(securityHeaders);

  app.get('/api/health', (_req, res) => {
    sendSuccess(res, 200, 'OK', {
      status: 'ok',
      llm: { provider: deps.llm.name, model: deps.llm.model },
    });
  });

  app.use(
    '/api',
    createAnalysesRouter({
      config: deps.config,
      llm: deps.llm,
      store: deps.store,
      quota,
      captcha: deps.captcha ?? noopCaptcha,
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
