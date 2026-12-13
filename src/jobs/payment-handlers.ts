import { z } from 'zod';
import type { Database } from '../db/client.js';
import type { Logger } from '../lib/logger.js';
import {
  ADMIN_PAY_IN_START_TOPIC,
  ADMIN_PAY_IN_VERIFY_TOPIC,
  type AdminPayInsService,
} from '../modules/admin/admin-pay-ins.service.js';
import {
  SALARY_ACCOUNT_CHECK_TOPIC,
  type SalaryAccountService,
} from '../modules/salary-accounts/salary-accounts.service.js';
import { SPLIT_AUTOMATIC_TOPIC, type SplitsService } from '../modules/splits/splits.service.js';
import {
  TRANSFER_INITIATE_TOPIC,
  TRANSFER_VERIFY_TOPIC,
  type TransfersService,
} from '../modules/splits/transfers.service.js';
import type { PaymentProvider } from '../ports/payment-provider.js';
import {
  createProviderEventHandler,
  PROVIDER_EVENT_TOPIC,
} from '../webhooks/provider-event-processor.js';
import type { OutboxHandler } from './outbox-worker.js';

const accountCheckPayload = z.object({
  userId: z.uuid(),
  reference: z.string().min(1),
  check: z.int().positive(),
});
const automaticSplitPayload = z.object({ salaryReceiptId: z.uuid() });
const transferPayload = z.object({ transferId: z.uuid() });
const verifyPayload = transferPayload.extend({ check: z.int().positive() });
const adminPayInPayload = z.object({ payInId: z.uuid() });
const adminPayInVerifyPayload = adminPayInPayload.extend({ check: z.int().positive() });

/**
 * Outbox handlers for payment work: checking salary account openings, acting on webhooks, splitting
 * pay-ins, paying beneficiaries and sending admin test pay-ins.
 */
export function createPaymentOutboxHandlers(deps: {
  db: Database;
  logger: Logger;
  provider: PaymentProvider;
  salaryAccountService: SalaryAccountService;
  splitsService: SplitsService;
  transfersService: TransfersService;
  adminPayInsService: AdminPayInsService;
}): Record<string, OutboxHandler> {
  return {
    [SALARY_ACCOUNT_CHECK_TOPIC]: async (payload) => {
      const { userId, reference, check } = accountCheckPayload.parse(payload);
      await deps.salaryAccountService.check(userId, reference, check);
    },
    [PROVIDER_EVENT_TOPIC]: createProviderEventHandler(deps),
    [SPLIT_AUTOMATIC_TOPIC]: async (payload) => {
      await deps.splitsService.runAutomatic(automaticSplitPayload.parse(payload).salaryReceiptId);
    },
    [TRANSFER_INITIATE_TOPIC]: async (payload) => {
      await deps.transfersService.initiate(transferPayload.parse(payload).transferId);
    },
    [TRANSFER_VERIFY_TOPIC]: async (payload) => {
      const { transferId, check } = verifyPayload.parse(payload);
      await deps.transfersService.verify(transferId, check);
    },
    [ADMIN_PAY_IN_START_TOPIC]: async (payload) => {
      await deps.adminPayInsService.start(adminPayInPayload.parse(payload).payInId);
    },
    [ADMIN_PAY_IN_VERIFY_TOPIC]: async (payload) => {
      const { payInId, check } = adminPayInVerifyPayload.parse(payload);
      await deps.adminPayInsService.verify(payInId, check);
    },
  };
}
