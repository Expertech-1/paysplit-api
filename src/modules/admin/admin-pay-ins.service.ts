import type { Database, Executor } from '../../db/client.js';
import type { AdminPayIn, SalaryReceipt, User } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import {
  PaymentRejectedError,
  type PaymentProvider,
  type PayInEvent,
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
  claimAdminPayInSubmission,
  findAdminPayIn,
  findAdminPayInByIdempotencyKey,
  findAdminPayInForUpdate,
  insertAdminPayIn,
  listAdminPayIns,
  updateOpenAdminPayIn,
} from './admin-pay-ins.repository.js';
import type { AdminPayInDto, AdminPayInSummaryDto, PayInEligibilityDto } from './admin.schemas.js';

/**
 * Outbox topic: create a queued test pay-in at the provider, which answers with a sandbox
 * checkout the admin pays. Payload { payInId }.
 */
export const ADMIN_PAY_IN_START_TOPIC = 'admin_pay_in.start';
/** Outbox topic: check a pending pay-in with the provider. Payload { payInId, check }. */
export const ADMIN_PAY_IN_VERIFY_TOPIC = 'admin_pay_in.verify';

/** First check two minutes after sending, then doubling, at most an hour apart. */
const FIRST_CHECK_DELAY_MS = 2 * 60 * 1000;
const MAX_CHECK_DELAY_MS = 60 * 60 * 1000;
/** A few hours of checks; after that only a webhook can confirm it. */
export const MAX_PAY_IN_CHECKS = 8;

export function verifyDelayMs(check: number): number {
  return Math.min(FIRST_CHECK_DELAY_MS * 2 ** (check - 1), MAX_CHECK_DELAY_MS);
}

function ineligibleMessage(reason: PayInEligibilityDto['reason']): string {
  return reason === 'kyc_not_approved'
    ? 'This user has not finished identity verification, so they cannot get a pay-in.'
    : 'This user has no active salary account yet, so they cannot get a pay-in.';
}

const SYSTEM_CONTEXT: RequestContext = { ip: null, userAgent: null };

/**
 * Runs in the transaction that records the pay-in's salary receipt, with the user's salary
 * account locked. Only the provider confirms a test pay-in: its webhook or a status check.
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
  // The money arrived, so this wins even over an earlier failure answer.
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
      submittedMinor: payIn.amountMinor.toString(),
      amountMinor: receipt.amountMinor.toString(),
      currency: receipt.currency,
      // The provider's amount is what arrived and is what gets split; a difference is flagged.
      amountMatches:
        payIn.amountMinor === receipt.amountMinor && payIn.currency === receipt.currency,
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
  /** Outbox handler: asks the provider about a pending pay-in whose webhook has not come. */
  verify(payInId: string, check: number): Promise<void>;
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
  /** The admin's checkout returns to the pay-in's page in the web app. */
  webAppUrl: string;
  /** Records a confirmed pay-in exactly as its webhook would (idempotent by reference). */
  recordPayIn: (payIn: PayInEvent) => Promise<string>;
}): AdminPayInsService {
  const { db, provider, logger, webAppUrl, recordPayIn } = deps;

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

  /** Fails a pay-in that has not been confirmed, with the reason and an audit event. */
  async function fail(tx: Executor, payIn: AdminPayIn, failureReason: string): Promise<void> {
    const failed = await updateOpenAdminPayIn(tx, payIn.id, { status: 'failed', failureReason });
    if (!failed) return;
    await recordAuditEvent(tx, {
      action: 'admin.pay_in_failed',
      actorUserId: null,
      context: SYSTEM_CONTEXT,
      subjectType: 'admin_pay_in',
      subjectId: payIn.id,
      metadata: { userId: payIn.userId, reason: failureReason },
    });
  }

  /**
   * Saves what the provider answered. Only `failed` is final here: anything else waits for the
   * webhook or a later check that finds it paid. Whichever confirms it first wins.
   */
  async function settle(payIn: AdminPayIn, result: TestPayInResult, check: number): Promise<void> {
    await db.transaction(async (tx) => {
      const current = await findAdminPayInForUpdate(tx, payIn.id);
      if (current?.status !== 'queued' && current?.status !== 'pending') return;
      if (result.state === 'failed') {
        await fail(tx, current, result.failureReason ?? 'The provider refused the pay-in.');
        return;
      }
      // A check may answer without the checkout link: keep the one the provider gave first.
      const checkoutUrl = result.checkoutUrl ?? current.checkoutUrl;
      if (current.status === 'queued' || checkoutUrl !== current.checkoutUrl) {
        await updateOpenAdminPayIn(tx, payIn.id, { status: 'pending', checkoutUrl });
      }
      if (check <= MAX_PAY_IN_CHECKS) {
        await enqueueOutboxMessage(
          tx,
          ADMIN_PAY_IN_VERIFY_TOPIC,
          { payInId: payIn.id, check },
          { availableAt: new Date(Date.now() + verifyDelayMs(check)) },
        );
      } else {
        logger.warn({ payInId: payIn.id }, 'Test pay-in still unconfirmed after every check');
      }
    });
  }

  /**
   * Creates the sandbox payment. A refusal for a reference the provider already has means it
   * got it.
   */
  async function charge(payments: PaymentProvider, payIn: AdminPayIn, payer: User) {
    try {
      return await payments.startTestPayIn({
        reference: payIn.id,
        amountMinor: payIn.amountMinor,
        currency: payIn.currency,
        payer: { email: payer.email, name: `${payer.firstName} ${payer.lastName}` },
        returnUrl: `${webAppUrl}/admin/pay-ins/${payIn.id}`,
      });
    } catch (error) {
      if (!(error instanceof PaymentRejectedError)) throw error;
      const known = await payments.verifyTestPayIn(payIn.id);
      if (known) return known;
      logger.warn({ payInId: payIn.id, err: error }, 'Provider refused a test pay-in');
      return {
        reference: payIn.id,
        state: 'failed' as const,
        payIn: null,
        checkoutUrl: null,
        failureReason: error.message,
      };
    }
  }

  return {
    async create(adminUserId, input, context) {
      const payments = requireTestProvider();
      const replay = (row: AdminPayIn) => {
        if (row.userId !== input.userId || row.amountMinor !== input.amountMinor) {
          throw new AppError(
            'CONFLICT',
            409,
            'This pay-in key was used for another user or amount. Start a new pay-in.',
          );
        }
        return { created: false, row };
      };
      const payIn = await db.transaction(async (tx) => {
        const previous = await findAdminPayInByIdempotencyKey(
          tx,
          adminUserId,
          input.idempotencyKey,
        );
        if (previous) return replay(previous);

        const user = await findUserById(tx, input.userId);
        if (user?.role !== 'user')
          throw new AppError('NOT_FOUND', 404, 'This user does not exist.');
        const salary = await findSalaryAccount(tx, user.id);
        const kyc = await findKycVerification(tx, user.id);
        const eligibility = payInEligibility(kyc?.status ?? null, salary?.status ?? null);
        if (!salary || !eligibility.eligible) {
          throw new AppError('PAY_IN_NOT_ALLOWED', 409, ineligibleMessage(eligibility.reason));
        }
        const row = await insertAdminPayIn(tx, {
          adminUserId,
          idempotencyKey: input.idempotencyKey,
          userId: user.id,
          provider: payments.name,
          amountMinor: input.amountMinor,
          currency: salary.currency,
        });
        if (!row) {
          // A concurrent request with the same key inserted it first.
          const raced = await findAdminPayInByIdempotencyKey(tx, adminUserId, input.idempotencyKey);
          if (!raced) throw new Error('Admin pay-in was neither inserted nor found');
          return replay(raced);
        }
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
      const payIn = await findAdminPayIn(db, payInId);
      if (payIn?.status !== 'queued') return;
      // The configuration or the user may have changed since it was queued.
      const notStartable = await db.transaction(async (tx) => {
        if (!provider?.testMode) {
          await fail(tx, payIn, 'The payment provider is not in test mode.');
          return true;
        }
        const salary = await findSalaryAccount(tx, payIn.userId);
        const kyc = await findKycVerification(tx, payIn.userId);
        const eligibility = payInEligibility(kyc?.status ?? null, salary?.status ?? null);
        if (eligibility.eligible) return false;
        await fail(tx, payIn, ineligibleMessage(eligibility.reason));
        return true;
      });
      if (notStartable || !provider) return;
      const user = await findUserById(db, payIn.userId);
      if (!user) throw new Error(`User ${payIn.userId} of admin pay-in ${payInId} does not exist`);

      // Only the delivery that claims the first send charges at once; any later one (a retry
      // after an error, or an overlapping delivery) asks the provider first.
      const claimed = await claimAdminPayInSubmission(db, payIn.id);
      const result =
        (!claimed && (await provider.verifyTestPayIn(payIn.id))) ||
        (await charge(provider, payIn, user));
      await settle(payIn, result, 1);
      logger.info({ payInId, state: result.state }, 'Test pay-in sent');
    },

    async verify(payInId, check) {
      const payIn = await findAdminPayIn(db, payInId);
      if (payIn?.status !== 'pending' || !provider) return;
      const result = await provider.verifyTestPayIn(payIn.id);
      if (!result) {
        await db.transaction((tx) => fail(tx, payIn, 'The provider has no record of this pay-in.'));
        return;
      }
      // Confirms the pay-in without its webhook, which never comes when none is configured.
      if (result.payIn) {
        const outcome = await recordPayIn(result.payIn);
        logger.info({ payInId, outcome }, 'Test pay-in confirmed by a check');
        return;
      }
      await settle(payIn, result, check + 1);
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
