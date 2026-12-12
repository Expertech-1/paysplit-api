import * as Sentry from '@sentry/node';
import { createPremblyVerificationProvider } from './adapters/prembly/prembly-verification-provider.js';
import { createPaystackPaymentProvider } from './adapters/paystack/paystack-payment-provider.js';
import { createResendEmailProvider } from './adapters/resend/resend-email-provider.js';
import { createVerificationRouter } from './adapters/router.js';
import { createApp, createServices } from './app.js';
import { loadEnv } from './config/env.js';
import { createDatabase } from './db/client.js';
import { createOutboxWorker, type OutboxHandler } from './jobs/outbox-worker.js';
import { createPaymentOutboxHandlers } from './jobs/payment-handlers.js';
import { createAccessTokenSigner } from './lib/access-tokens.js';
import { createLogger } from './lib/logger.js';
import { sentryOptions } from './lib/sentry.js';
import {
  createEmailOutboxHandler,
  EMAIL_SEND_TOPIC,
} from './modules/notifications/email-outbox.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const env = loadEnv();
const logger = createLogger(env);

if (env.SENTRY_DSN) {
  Sentry.init(sentryOptions(env.SENTRY_DSN, env.NODE_ENV));
}

const { db, pool } = createDatabase(env);
const signer = await createAccessTokenSigner(env);
const verificationRouter = createVerificationRouter(
  env.PREMBLY_API_KEY
    ? {
        NG: createPremblyVerificationProvider({
          baseUrl: env.PREMBLY_BASE_URL,
          apiKey: env.PREMBLY_API_KEY,
          appId: env.PREMBLY_APP_ID,
        }),
      }
    : {},
);
if (!env.PREMBLY_API_KEY) {
  logger.warn('PREMBLY_API_KEY not set: KYC checks answer 503 until it is');
}
const paymentProvider = env.PAYSTACK_SECRET_KEY
  ? createPaystackPaymentProvider({
      baseUrl: env.PAYSTACK_BASE_URL,
      secretKey: env.PAYSTACK_SECRET_KEY,
      webhookSigningSecret: env.PAYSTACK_WEBHOOK_SECRET,
      preferredBank: env.PAYSTACK_DVA_BANK,
    })
  : undefined;
if (!paymentProvider) {
  logger.warn('PAYSTACK_SECRET_KEY not set: salary accounts and webhooks answer 503 until it is');
}
const deps = { env, db, logger, signer, verificationRouter, paymentProvider };
const services = createServices(deps);
const app = createApp(deps, services);

// Each topic is delivered only once its provider is configured; until then it waits queued.
const outboxHandlers: Record<string, OutboxHandler> = {};
if (env.RESEND_API_KEY && env.EMAIL_FROM) {
  outboxHandlers[EMAIL_SEND_TOPIC] = createEmailOutboxHandler(
    createResendEmailProvider({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM }),
  );
} else {
  logger.warn(
    'RESEND_API_KEY or EMAIL_FROM not set: emails stay queued in the outbox until they are',
  );
}
if (paymentProvider && services.transfersService) {
  Object.assign(
    outboxHandlers,
    createPaymentOutboxHandlers({
      db,
      logger,
      provider: paymentProvider,
      salaryAccountService: services.salaryAccountService,
      splitsService: services.splitsService,
      transfersService: services.transfersService,
      adminPayInsService: services.adminPayInsService,
    }),
  );
}
const outboxWorker = createOutboxWorker({ db, logger, handlers: outboxHandlers });
outboxWorker.start();

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, 'PaySplit API listening');
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Shutting down');
  const forceExit = setTimeout(() => {
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();
  await new Promise<void>((resolve) =>
    server.close(() => {
      resolve();
    }),
  );
  await outboxWorker.stop();
  await pool.end();
  await Sentry.close(2_000);
  process.exit(0);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => void shutdown(signal));
}
