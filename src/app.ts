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
import type { PaymentProvider } from './ports/payment-provider.js';
import { createAdminRouter } from './modules/admin/admin.routes.js';
import { createAdminService } from './modules/admin/admin.service.js';
import {
  createAdminPayInsService,
  type AdminPayInsService,
} from './modules/admin/admin-pay-ins.service.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { createKycRouter, SELFIE_PATH } from './modules/kyc/kyc.routes.js';
import { createKycService } from './modules/kyc/kyc.service.js';
import { createBanksRouter } from './modules/banks/banks.routes.js';
import { createBanksService } from './modules/banks/banks.service.js';
import { createBeneficiariesRouter } from './modules/beneficiaries/beneficiaries.routes.js';
import { createBeneficiariesService } from './modules/beneficiaries/beneficiaries.service.js';
import { createSalaryAccountRouter } from './modules/salary-accounts/salary-accounts.routes.js';
import {
  createSalaryAccountService,
  type SalaryAccountService,
} from './modules/salary-accounts/salary-accounts.service.js';
import { createSplitRulesRouter } from './modules/split-rules/split-rules.routes.js';
import {
  createSplitRulesService,
  removeSplitRuleOfDestination,
} from './modules/split-rules/split-rules.service.js';
import { createWalletsRouter } from './modules/wallets/wallets.routes.js';
import { createWalletsService } from './modules/wallets/wallets.service.js';
import { createSplitsRouter } from './modules/splits/splits.routes.js';
import {
  createSplitsService,
  enqueueAutomaticSplit,
  type SplitsService,
} from './modules/splits/splits.service.js';
import {
  createTransfersService,
  type TransfersService,
} from './modules/splits/transfers.service.js';
import { createTransactionsRouter } from './modules/transactions/transactions.routes.js';
import { createTransactionsService } from './modules/transactions/transactions.service.js';
import { createUsersRouter } from './modules/users/users.routes.js';
import { createUsersService } from './modules/users/users.service.js';
import { buildOpenApiDocument } from './openapi/document.js';
import {
  createHepaidWebhookRouter,
  HEPAID_WEBHOOK_PATH,
} from './webhooks/hepaid-webhook.routes.js';

export interface AppDependencies {
  env: Env;
  db: Database;
  logger: Logger;
  signer: AccessTokenSigner;
  verificationRouter: VerificationRouter;
  /** Nigerian payments (HePaid); undefined when not configured. */
  paymentProvider: PaymentProvider | undefined;
}

/** Services the background jobs share with the HTTP app. */
export interface AppServices {
  salaryAccountService: SalaryAccountService;
  splitsService: SplitsService;
  /** Undefined when payments are not configured. */
  transfersService: TransfersService | undefined;
  adminPayInsService: AdminPayInsService;
}

const JSON_BODY_LIMIT = '100kb';

/** Builds the services the HTTP app and the background jobs share. */
export function createServices(
  deps: Pick<AppDependencies, 'env' | 'db' | 'logger' | 'paymentProvider'>,
): AppServices {
  const { db, logger, paymentProvider } = deps;
  const webAppUrl = deps.env.WEB_APP_URL;
  const salaryAccountService = createSalaryAccountService({
    db,
    provider: paymentProvider,
    logger,
    webAppUrl,
    onSalaryReceived: (tx, receipt) => enqueueAutomaticSplit(tx, receipt.id),
  });
  return {
    salaryAccountService,
    splitsService: createSplitsService({ db, logger }),
    transfersService:
      paymentProvider &&
      createTransfersService({ db, provider: paymentProvider, logger, webAppUrl }),
    adminPayInsService: createAdminPayInsService({
      db,
      provider: paymentProvider,
      logger,
      webAppUrl,
      recordPayIn: (payIn) => salaryAccountService.applyEvent(payIn),
    }),
  };
}

export function createApp(
  deps: AppDependencies,
  { salaryAccountService, splitsService, adminPayInsService }: AppServices = createServices(deps),
): Express {
  const { env, db, logger, signer, verificationRouter, paymentProvider } = deps;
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
  const banksService = createBanksService({ provider: paymentProvider, logger });
  const beneficiariesService = createBeneficiariesService({
    db,
    banksService,
    onRemoved: (tx, beneficiary) =>
      removeSplitRuleOfDestination(tx, { beneficiaryId: beneficiary.id }),
  });
  const walletsService = createWalletsService({
    db,
    onRemoved: (tx, wallet) => removeSplitRuleOfDestination(tx, { walletId: wallet.id }),
  });
  const splitRulesService = createSplitRulesService({ db });
  const transactionsService = createTransactionsService({ db });
  const adminService = createAdminService({
    db,
    walletsService,
    beneficiariesService,
    splitRulesService,
    splitsService,
    adminPayInsService,
  });
  const requireAuth = createRequireAuth(authService);
  const rateLimiters = createRateLimiters(env);
  const openApiDocument = buildOpenApiDocument();

  app.use(pinoHttp({ logger, quietReqLogger: true, autoLogging: env.NODE_ENV !== 'test' }));
  app.use(helmet());
  app.use(cors({ origin: env.WEB_APP_URL, credentials: false }));
  // These routes read their own bodies: the selfie a larger one after authentication and rate
  // limits, the webhook the raw bytes its signature covers.
  const ownBodyPaths = new Set([SELFIE_PATH, HEPAID_WEBHOOK_PATH]);
  const jsonParser: RequestHandler = express.json({ limit: JSON_BODY_LIMIT });
  app.use((req, res, next) => {
    if (ownBodyPaths.has(req.path)) {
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

  const lookupsByUser = rateLimiters.bankLookupsByUser;
  app.use('/v1/banks', createBanksRouter({ banksService, requireAuth, lookupsByUser }));
  app.use(
    '/v1/beneficiaries',
    createBeneficiariesRouter({ beneficiariesService, requireAuth, lookupsByUser }),
  );
  app.use('/v1/wallets', createWalletsRouter({ walletsService, requireAuth }));
  app.use('/v1/split-rules', createSplitRulesRouter({ splitRulesService, requireAuth }));
  app.use(
    '/v1/splits',
    createSplitsRouter({
      splitsService,
      requireAuth,
      runsByIp: rateLimit(ipRateLimitOptions(env.RATE_LIMIT_SPLIT_RUNS_PER_IP)),
      runsByUser: rateLimiters.splitRunsByUser,
    }),
  );
  app.use(
    '/v1',
    createTransactionsRouter({
      transactionsService,
      requireAuth,
      documentsByUser: rateLimiters.documentsByUser,
    }),
  );
  app.use(
    '/v1/salary-account',
    createSalaryAccountRouter({
      salaryAccountService,
      requireAuth,
      requestsByUser: rateLimiters.salaryAccountOpeningsByUser,
    }),
  );
  app.use('/v1/admin', createAdminRouter({ adminService, adminPayInsService, requireAuth }));
  app.use(
    createHepaidWebhookRouter({
      db,
      provider: paymentProvider,
      logger,
      rateLimit: rateLimit(ipRateLimitOptions(env.RATE_LIMIT_WEBHOOKS_PER_IP)),
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}
