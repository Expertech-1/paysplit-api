import * as Sentry from '@sentry/node';
import { createPremblyVerificationProvider } from './adapters/prembly/prembly-verification-provider.js';
import { createHepaidPaymentProvider } from './adapters/hepaid/hepaid-payment-provider.js';
import { createZeptomailEmailProvider } from './adapters/zeptomail/zeptomail-email-provider.js';
import { createVerificationRouter } from './adapters/router.js';
import { createApp, createServices } from './app.js';
import { loadEnv } from './config/env.js';
import { createDatabase } from './db/client.js';
import { createOutboxWorker, type OutboxHandler } from './jobs/outbox-worker.js';
import { createPayInPoller } from './jobs/pay-in-poller.js';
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
const paymentProvider = env.HEPAID_SECRET_KEY
  ? createHepaidPaymentProvider({
      baseUrl: env.HEPAID_BASE_URL,
      secretKey: env.HEPAID_SECRET_KEY,
      webhookSecret: env.HEPAID_WEBHOOK_SECRET,
    })
  : undefined;
if (!paymentProvider) {
  logger.warn('HEPAID_SECRET_KEY not set: salary accounts and webhooks answer 503 until it is');
} else if (!env.HEPAID_WEBHOOK_SECRET) {
  logger.info(
    { intervalSeconds: env.PAY_IN_POLL_INTERVAL_SECONDS },
    'HEPAID_WEBHOOK_SECRET not set: webhooks are refused and HePaid is polled for pay-ins',
  );
}
const deps = { env, db, logger, signer, verificationRouter, paymentProvider };
const services = createServices(deps);
const app = createApp(deps, services);

// Each topic is delivered only once its provider is configured; until then it waits queued.
const outboxHandlers: Record<string, OutboxHandler> = {};
if (env.ZEPTOMAIL_TOKEN && env.EMAIL_FROM) {
  outboxHandlers[EMAIL_SEND_TOPIC] = createEmailOutboxHandler(
    createZeptomailEmailProvider({
      token: env.ZEPTOMAIL_TOKEN,
      fromAddress: env.EMAIL_FROM,
      fromName: env.EMAIL_FROM_NAME,
    }),
  );
} else {
  logger.warn(
    'ZEPTOMAIL_TOKEN or EMAIL_FROM not set: emails stay queued in the outbox until they are',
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

// Without webhooks, salary pay-ins are found by polling; transfers and test pay-ins already have
// their own status checks in the outbox.
const payInPoller =
  paymentProvider && !env.HEPAID_WEBHOOK_SECRET
    ? createPayInPoller({
        logger,
        intervalMs: env.PAY_IN_POLL_INTERVAL_SECONDS * 1000,
        poll: () => services.salaryAccountService.pollPayIns(),
      })
    : undefined;
payInPoller?.start();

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
  await payInPoller?.stop();
  await outboxWorker.stop();
  await pool.end();
  await Sentry.close(2_000);
  process.exit(0);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => void shutdown(signal));
}
