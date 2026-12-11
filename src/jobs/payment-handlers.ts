import { z } from 'zod';
import type { Database } from '../db/client.js';
import type { Logger } from '../lib/logger.js';
import {
  SALARY_ACCOUNT_OPEN_TOPIC,
  type SalaryAccountService,
} from '../modules/salary-accounts/salary-accounts.service.js';
import type { PaymentProvider } from '../ports/payment-provider.js';
import {
  createProviderEventHandler,
  PROVIDER_EVENT_TOPIC,
} from '../webhooks/provider-event-processor.js';
import type { OutboxHandler } from './outbox-worker.js';

const openAccountPayload = z.object({ userId: z.uuid() });

/** Outbox handlers for payment work: opening salary accounts and acting on webhooks. */
export function createPaymentOutboxHandlers(deps: {
  db: Database;
  logger: Logger;
  provider: PaymentProvider;
  salaryAccountService: SalaryAccountService;
}): Record<string, OutboxHandler> {
  return {
    [SALARY_ACCOUNT_OPEN_TOPIC]: async (payload) => {
      await deps.salaryAccountService.open(openAccountPayload.parse(payload).userId);
    },
    [PROVIDER_EVENT_TOPIC]: createProviderEventHandler(deps),
  };
}
