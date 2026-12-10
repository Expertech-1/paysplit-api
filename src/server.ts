import * as Sentry from '@sentry/node';
import { createPremblyVerificationProvider } from './adapters/prembly/prembly-verification-provider.js';
import { createResendEmailProvider } from './adapters/resend/resend-email-provider.js';
import { createVerificationRouter } from './adapters/router.js';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createDatabase } from './db/client.js';
import { createOutboxWorker, type OutboxWorker } from './jobs/outbox-worker.js';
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
  env.PREMBLY_API_KEY && env.PREMBLY_APP_ID
    ? {
        NG: createPremblyVerificationProvider({
          baseUrl: env.PREMBLY_BASE_URL,
          apiKey: env.PREMBLY_API_KEY,
          appId: env.PREMBLY_APP_ID,
        }),
      }
    : {},
);
if (!env.PREMBLY_API_KEY || !env.PREMBLY_APP_ID) {
  logger.warn('PREMBLY_API_KEY or PREMBLY_APP_ID not set: KYC checks answer 503 until they are');
}
const app = createApp({ env, db, logger, signer, verificationRouter });

let outboxWorker: OutboxWorker | undefined;
if (env.RESEND_API_KEY && env.EMAIL_FROM) {
  const emailProvider = createResendEmailProvider({
    apiKey: env.RESEND_API_KEY,
    from: env.EMAIL_FROM,
  });
  outboxWorker = createOutboxWorker({
    db,
    logger,
    handlers: { [EMAIL_SEND_TOPIC]: createEmailOutboxHandler(emailProvider) },
  });
  outboxWorker.start();
} else {
  logger.warn(
    'RESEND_API_KEY or EMAIL_FROM not set: emails stay queued in the outbox until they are',
  );
}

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
  await outboxWorker?.stop();
  await pool.end();
  await Sentry.close(2_000);
  process.exit(0);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => void shutdown(signal));
}
