import { describe, expect, it } from 'vitest';
import { outboxMessages } from '../../src/db/schema/index.js';
import { createOutboxWorker } from '../../src/jobs/outbox-worker.js';
import { createLogger } from '../../src/lib/logger.js';
import {
  createEmailOutboxHandler,
  EMAIL_SEND_TOPIC,
  enqueueEmail,
} from '../../src/modules/notifications/email-outbox.js';
import { enqueueOutboxMessage } from '../../src/modules/outbox/outbox.repository.js';
import type { EmailMessage, EmailProvider } from '../../src/ports/email-provider.js';
import { useTestApp } from '../support/test-app.js';

const ctx = useTestApp();
const logger = createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' });
const message: EmailMessage = { to: 'ada@example.com', subject: 'Hello', text: 'Body' };

/** Test double for the email port; the delivered app always uses the real provider. */
function recordingProvider(failuresBeforeSuccess = 0) {
  const sent: { message: EmailMessage; key: string }[] = [];
  let failures = failuresBeforeSuccess;
  const provider: EmailProvider = {
    send(email, key) {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('provider unavailable'));
      }
      sent.push({ message: email, key });
      return Promise.resolve();
    },
  };
  return { provider, sent };
}

// available_at is stamped by Postgres with microseconds; JS clocks have milliseconds. Run the
// test clock a second ahead so a just-queued message is always due.
const AHEAD_MS = 1_000;

function worker(
  provider: EmailProvider,
  now = () => new Date(Date.now() + AHEAD_MS),
  maxAttempts = 3,
) {
  return createOutboxWorker({
    db: ctx.db,
    logger,
    now,
    maxAttempts,
    handlers: { [EMAIL_SEND_TOPIC]: createEmailOutboxHandler(provider) },
  });
}

describe('outbox worker', () => {
  it('delivers queued email once, keyed by message id, and clears the payload', async () => {
    await enqueueEmail(ctx.db, message);
    const { provider, sent } = recordingProvider();
    const outbox = worker(provider);

    expect(await outbox.runOnce()).toBe(1);
    expect(await outbox.runOnce()).toBe(0);

    const [row] = await ctx.db.select().from(outboxMessages);
    expect(sent).toEqual([{ message, key: `outbox-${row?.id ?? ''}` }]);
    expect(row).toMatchObject({ status: 'sent', payload: null, attempts: 1 });
  });

  it('retries with backoff and gives up after the maximum attempts', async () => {
    await enqueueEmail(ctx.db, message);
    const { provider, sent } = recordingProvider(Number.POSITIVE_INFINITY);
    let clock = Date.now() + AHEAD_MS;
    const outbox = worker(provider, () => new Date(clock));

    await outbox.runOnce();
    let [row] = await ctx.db.select().from(outboxMessages);
    expect(row).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'provider unavailable',
    });
    expect(await outbox.runOnce()).toBe(0); // not due yet

    for (let attempt = 0; attempt < 2; attempt += 1) {
      clock += 60 * 60 * 1000;
      await outbox.runOnce();
    }
    [row] = await ctx.db.select().from(outboxMessages);
    expect(row).toMatchObject({ status: 'dead', attempts: 3 });
    expect(sent).toHaveLength(0);
  });

  it('leaves topics without a handler queued for a worker that has one', async () => {
    await enqueueOutboxMessage(ctx.db, 'salary_account.open', { userId: 'someone' });
    const { provider } = recordingProvider();

    expect(await worker(provider).runOnce()).toBe(0);
    const [queued] = await ctx.db.select().from(outboxMessages);
    expect(queued).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('recovers after a transient failure', async () => {
    await enqueueEmail(ctx.db, message);
    const { provider, sent } = recordingProvider(1);
    let clock = Date.now() + AHEAD_MS;
    const outbox = worker(provider, () => new Date(clock));

    await outbox.runOnce();
    clock += 60_000;
    await outbox.runOnce();
    expect(sent).toHaveLength(1);
  });
});

describe('outbox claims', () => {
  it('hides a claimed message from other polls until its lease ends', async () => {
    await enqueueEmail(ctx.db, message);
    let release: () => void = () => undefined;
    const slow: EmailProvider = {
      send: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    };
    const first = worker(slow);
    const { provider, sent } = recordingProvider();
    const second = worker(provider);

    const delivering = first.runOnce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await second.runOnce()).toBe(0);
    release();
    await delivering;
    expect(sent).toHaveLength(0);
    const [row] = await ctx.db.select().from(outboxMessages);
    expect(row?.status).toBe('sent');
  });
});
