import { withoutQueryParams } from '../db/errors.js';
import type { Logger } from '../lib/logger.js';

export interface PayInPoller {
  start(): void;
  stop(): Promise<void>;
}

/**
 * Asks the provider for new pay-ins on a fixed interval, for when no webhook endpoint is
 * configured. Each poll only reads; recording what it finds is idempotent, so a missed or repeated
 * poll is caught up by the next one.
 */
export function createPayInPoller({
  logger,
  intervalMs,
  poll,
}: {
  logger: Logger;
  intervalMs: number;
  /** Records new pay-ins and returns how many there were. */
  poll: () => Promise<number>;
}): PayInPoller {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopped = true;

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      running = poll()
        .then((recorded) => {
          if (recorded > 0) logger.info({ recorded }, 'Pay-ins found by polling');
        })
        .catch((error: unknown) => {
          logger.error({ err: withoutQueryParams(error) }, 'Pay-in poll failed');
        })
        .finally(schedule);
    }, intervalMs);
  }

  return {
    start() {
      stopped = false;
      schedule();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
