import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { VerificationRouter } from './adapters/router.js';
import type { Env } from './config/env.js';
import type { Database } from './db/client.js';
import { createClientIpResolver } from './http/client-ip.js';
import { createErrorHandler, notFoundHandler } from './http/middleware/error-handler.js';
import { createRequireAuth } from './http/middleware/require-auth.js';
import { createRateLimiters, ipRateLimitOptions } from './http/rate-limits.js';
import type { AccessTokenSigner } from './lib/access-tokens.js';
import type { Logger } from './lib/logger.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { createKycRouter, SELFIE_PATH } from './modules/kyc/kyc.routes.js';
import { createKycService } from './modules/kyc/kyc.service.js';
import { createUsersRouter } from './modules/users/users.routes.js';
import { createUsersService } from './modules/users/users.service.js';
import { buildOpenApiDocument } from './openapi/document.js';

export interface AppDependencies {
  env: Env;
  db: Database;
  logger: Logger;
  signer: AccessTokenSigner;
  verificationRouter: VerificationRouter;
}

const JSON_BODY_LIMIT = '100kb';

export function createApp({
  env,
  db,
  logger,
  signer,
  verificationRouter,
}: AppDependencies): Express {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY);

  const authService = createAuthService({ db, signer, webAppUrl: env.WEB_APP_URL });
  const usersService = createUsersService({ db });
  const kycService = createKycService({
    db,
    router: verificationRouter,
    logger,
    webAppUrl: env.WEB_APP_URL,
  });
  const requireAuth = createRequireAuth(authService);
  const rateLimiters = createRateLimiters(env);
  const openApiDocument = buildOpenApiDocument();

  app.use(pinoHttp({ logger, quietReqLogger: true, autoLogging: env.NODE_ENV !== 'test' }));
  app.use(helmet());
  app.use(cors({ origin: env.WEB_APP_URL, credentials: false }));
  // The selfie route parses its own larger body, after authentication and rate limits.
  const jsonParser: RequestHandler = express.json({ limit: JSON_BODY_LIMIT });
  app.use((req, res, next) => {
    if (req.path === SELFIE_PATH) {
      next();
      return;
    }
    jsonParser(req, res, next);
  });
  app.use(createClientIpResolver(env.PROXY_SHARED_SECRET));

  app.use(createHealthRouter({ db, logger }));
  app.get('/openapi.json', (_req, res) => {
    res.json(openApiDocument);
  });
  app.use('/v1', rateLimit(ipRateLimitOptions(env.RATE_LIMIT_API_PER_IP)));
  app.use('/v1/auth', rateLimit(ipRateLimitOptions(env.RATE_LIMIT_AUTH_PER_IP)));
  app.use('/v1/auth', createAuthRouter({ authService, requireAuth, rateLimiters }));
  app.use('/v1', createUsersRouter({ usersService, requireAuth }));
  app.use(
    '/v1/kyc',
    createKycRouter({
      kycService,
      requireAuth,
      submissionsByIp: rateLimit(ipRateLimitOptions(env.RATE_LIMIT_KYC_PER_IP)),
      submissionsByUser: rateLimiters.kycSubmissionsByUser,
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}
