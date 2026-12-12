import type { Database, Executor } from '../../db/client.js';
import type { AdminPayIn, SalaryReceipt, User } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import {
  PaymentRejectedError,
  type PaymentProvider,
  type TestPayInResult,
} from '../../ports/payment-provider.js';
import { recordAuditEvent } from '../audit/audit.repository.js';
import { findKycVerification } from '../kyc/kyc.repository.js';
import { enqueueOutboxMessage } from '../outbox/outbox.repository.js';
import {
  findSalaryAccount,
  findSalaryReceiptById,
  findSalaryReceiptsByIds,
} from '../salary-accounts/salary-accounts.repository.js';
import { toExecutionDto, toExecutionSummaries } from '../splits/splits.dto.js';
import { findExecutionsBySalaryReceipts, listAllocations } from '../splits/splits.repository.js';
import { findUserById } from '../users/users.repository.js';
import { payInEligibility, toPayInFields } from './admin.dto.js';
import { findUsersByIds } from './admin.repository.js';
import {
  findAdminPayIn,
  findAdminPayInByIdempotencyKey,
  findAdminPayInForUpdate,
  insertAdminPayIn,
  listAdminPayIns,
  updateOpenAdminPayIn,
} from './admin-pay-ins.repository.js';
import type { AdminPayInDto, AdminPayInSummaryDto } from './admin.schemas.js';

/** Outbox topic: send a queued test pay-in to the provider. Payload { payInId }. */
export const ADMIN_PAY_IN_START_TOPIC = 'admin_pay_in.start';

const SYSTEM_CONTEXT: RequestContext = { ip: null, userAgent: null };

/**
 * Runs in the transaction that records the pay-in's salary receipt, with the user's salary
 * account locked. The provider's webhook is the only thing that confirms a test pay-in.
 */
export async function confirmAdminPayIn(
  tx: Executor,
  payInId: string,
  receipt: SalaryReceipt,
): Promise<void> {
  const payIn = await findAdminPayInForUpdate(tx, payInId);
  if (!payIn) throw new Error(`Admin pay-in ${payInId} does not exist`);
  if (payIn.userId !== receipt.userId) {
    throw new Error(`Admin pay-in ${payInId} belongs to another user`);
  }
  // The money arrived, so the webhook wins even over an earlier failure answer.
  await updateOpenAdminPayIn(tx, payInId, {
    status: 'confirmed',
    failureReason: null,
    salaryReceiptId: receipt.id,
    confirmedAt: new Date(),
  });
  await recordAuditEvent(tx, {
    action: 'admin.pay_in_confirmed',
    actorUserId: null,
    context: SYSTEM_CONTEXT,
    subjectType: 'admin_pay_in',
    subjectId: payInId,
    metadata: {
      userId: receipt.userId,
      salaryReceiptId: receipt.id,
      amountMinor: receipt.amountMinor.toString(),
      currency: receipt.currency,
    },
  });
}

export interface AdminPayInsService {
  /** FR-32: queues a test pay-in for an eligible user, once per idempotency key. */
  create(
    adminUserId: string,
    input: { userId: string; amountMinor: bigint; idempotencyKey: string },
    context: RequestContext,
  ): Promise<{ created: boolean; payIn: AdminPayInDto }>;
  /** Outbox handler. Never charges twice: a pay-in that may have reached the provider is verified first. */
  start(payInId: string): Promise<void>;
  list(filter: {
    userId?: string | undefined;
    limit: number;
    offset: number;
  }): Promise<{ payIns: AdminPayInSummaryDto[]; total: number }>;
  get(id: string): Promise<AdminPayInDto>;
}

export function createAdminPayInsService(deps: {
  db: Database;
  /** Undefined when payments are not configured. */
  provider: PaymentProvider | undefined;
  logger: Logger;
}): AdminPayInsService {
  const { db, provider, logger } = deps;

  function requireTestProvider(): PaymentProvider {
    if (!provider) {
      throw new AppError(
        'PAYMENTS_UNAVAILABLE',
        503,
        'Payments are not configured, so test pay-ins cannot run.',
      );
    }
    if (!provider.testMode) {
      throw new AppError(
        'TEST_PAY_INS_UNAVAILABLE',
        409,
        'Test pay-ins run only with the payment provider in test mode.',
      );
    }
    return provider;
  }

  async function people(payIns: readonly AdminPayIn[]): Promise<Map<string, User>> {
    const ids = payIns.flatMap((payIn) => [payIn.userId, payIn.adminUserId]);
    return new Map((await findUsersByIds(db, ids)).map((user) => [user.id, user]));
  }

  function personOf(byId: Map<string, User>, id: string): User {
    const user = byId.get(id);
    if (!user) throw new Error(`User ${id} of an admin pay-in does not exist`);
    return user;
  }

  async function present(payIn: AdminPayIn): Promise<AdminPayInDto> {
    const byId = await people([payIn]);
    const receipt = payIn.salaryReceiptId
      ? await findSalaryReceiptById(db, payIn.salaryReceiptId)
      : undefined;
    const [execution] = await findExecutionsBySalaryReceipts(
      db,
      payIn.salaryReceiptId ? [payIn.salaryReceiptId] : [],
    );
    return {
      ...toPayInFields(
        payIn,
        { user: personOf(byId, payIn.userId), admin: personOf(byId, payIn.adminUserId) },
        receipt,
      ),
      split: execution
        ? toExecutionDto(execution, await listAllocations(db, [execution.id]))
        : null,
    };
  }

  /** Saves what the provider answered. A webhook that confirmed it first wins. */
  async function settle(payIn: AdminPayIn, result: TestPayInResult): Promise<void> {
    await db.transaction(async (tx) => {
      const current = await findAdminPayInForUpdate(tx, payIn.id);
      if (current?.status !== 'queued') return;
      if (result.state !== 'failed') {
        await updateOpenAdminPayIn(tx, payIn.id, { status: 'pending' });
        return;
      }
      const failureReason = result.failureReason ?? 'The provider refused the pay-in.';
      await updateOpenAdminPayIn(tx, payIn.id, { status: 'failed', failureReason });
      await recordAuditEvent(tx, {
        action: 'admin.pay_in_failed',
        actorUserId: null,
        context: SYSTEM_CONTEXT,
        subjectType: 'admin_pay_in',
        subjectId: payIn.id,
        metadata: { userId: payIn.userId, reason: failureReason },
      });
    });
  }

  return {
    async create(adminUserId, input, context) {
      const payments = requireTestProvider();
      const payIn = await db.transaction(async (tx) => {
        const previous = await findAdminPayInByIdempotencyKey(
          tx,
          adminUserId,
          input.idempotencyKey,
        );
        if (previous) return { created: false, row: previous };

        const user = await findUserById(tx, input.userId);
        if (user?.role !== 'user')
          throw new AppError('NOT_FOUND', 404, 'This user does not exist.');
        const salary = await findSalaryAccount(tx, user.id);
        const kyc = await findKycVerification(tx, user.id);
        const eligibility = payInEligibility(kyc?.status ?? null, salary?.status ?? null);
        if (!salary || !eligibility.eligible) {
          throw new AppError(
            'PAY_IN_NOT_ALLOWED',
            409,
            eligibility.reason === 'kyc_not_approved'
              ? 'This user has not finished identity verification, so they cannot get a pay-in.'
              : 'This user has no active salary account yet, so they cannot get a pay-in.',
          );
        }
        const row = await insertAdminPayIn(tx, {
          adminUserId,
          idempotencyKey: input.idempotencyKey,
          userId: user.id,
          provider: payments.name,
          amountMinor: input.amountMinor,
          currency: salary.currency,
        });
        if (!row) throw new Error('Admin pay-in was not inserted');
        await enqueueOutboxMessage(tx, ADMIN_PAY_IN_START_TOPIC, { payInId: row.id });
        await recordAuditEvent(tx, {
          action: 'admin.pay_in_started',
          actorUserId: adminUserId,
          context,
          subjectType: 'admin_pay_in',
          subjectId: row.id,
          metadata: {
            userId: user.id,
            amountMinor: input.amountMinor.toString(),
            currency: salary.currency,
          },
        });
        return { created: true, row };
      });
      return { created: payIn.created, payIn: await present(payIn.row) };
    },

    async start(payInId) {
      const payments = requireTestProvider();
      const payIn = await findAdminPayIn(db, payInId);
      if (payIn?.status !== 'queued') return;
      const user = await findUserById(db, payIn.userId);
      if (!user) throw new Error(`User ${payIn.userId} of admin pay-in ${payInId} does not exist`);

      // A request may have reached the provider before an error or crash: ask before charging.
      let result = payIn.submittedAt ? await payments.verifyTestPayIn(payIn.id) : null;
      if (!result) {
        await updateOpenAdminPayIn(db, payIn.id, { submittedAt: new Date() });
        try {
          result = await payments.startTestPayIn({
            reference: payIn.id,
            amountMinor: payIn.amountMinor,
            currency: payIn.currency,
            payerEmail: user.email,
          });
        } catch (error) {
          if (!(error instanceof PaymentRejectedError)) throw error;
          logger.warn({ payInId, err: error }, 'Provider refused a test pay-in');
          result = { reference: payIn.id, state: 'failed', failureReason: error.message };
        }
      }
      await settle(payIn, result);
      logger.info({ payInId, state: result.state }, 'Test pay-in sent');
    },

    async list(filter) {
      const { rows, total } = await listAdminPayIns(db, filter);
      const byId = await people(rows);
      const receiptIds = rows.flatMap((row) => (row.salaryReceiptId ? [row.salaryReceiptId] : []));
      const executions = await findExecutionsBySalaryReceipts(db, receiptIds);
      const summaries = toExecutionSummaries(
        executions,
        await listAllocations(
          db,
          executions.map((execution) => execution.id),
        ),
      );
      const receipts = await findSalaryReceiptsByIds(db, receiptIds);
      return {
        total,
        payIns: rows.map((payIn) => {
          const receipt = receipts.find((row) => row.id === payIn.salaryReceiptId);
          const execution = executions.find((row) => row.salaryReceiptId === payIn.salaryReceiptId);
          return {
            ...toPayInFields(
              payIn,
              { user: personOf(byId, payIn.userId), admin: personOf(byId, payIn.adminUserId) },
              receipt,
            ),
            split: summaries.find((summary) => summary.id === execution?.id) ?? null,
          };
        }),
      };
    },

    async get(id) {
      const payIn = await findAdminPayIn(db, id);
      if (!payIn) throw new AppError('NOT_FOUND', 404, 'This pay-in does not exist.');
      return present(payIn);
    },
  };
}
