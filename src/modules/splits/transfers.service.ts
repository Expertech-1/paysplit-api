import { z } from 'zod';
import {
  transferFeePosting,
  transferSettlementPosting,
} from '../../core/ledger/beneficiary-transfer.js';
import { reversalOf } from '../../core/ledger/posting.js';
import {
  canMoveTransfer,
  executionStatus,
  isFinalTransferState,
} from '../../core/split-engine/status.js';
import type { Database, Executor } from '../../db/client.js';
import type { Transfer } from '../../db/schema/index.js';
import type { Logger } from '../../lib/logger.js';
import {
  PaymentRejectedError,
  type PaymentProvider,
  type TransferResult,
} from '../../ports/payment-provider.js';
import { recordAuditEvent } from '../audit/audit.repository.js';
import {
  findLedgerTransactionId,
  findOrCreatePlatformAccount,
  getLedgerTransaction,
  insertLedgerPosting,
} from '../ledger/ledger.repository.js';
import { enqueueEmail } from '../notifications/email-outbox.js';
import { enqueueOutboxMessage } from '../outbox/outbox.repository.js';
import { findSalaryAccountForUpdate } from '../salary-accounts/salary-accounts.repository.js';
import { findUserById } from '../users/users.repository.js';
import {
  findAllocation,
  findTransfer,
  findTransferForUpdate,
  listAllocationStatuses,
  lockExecution,
  updateAllocation,
  updateExecution,
  updateTransfer,
} from './splits.repository.js';
import { transferFailedEmail, transferSucceededEmail } from './splits.emails.js';

/** Outbox topic: send a queued transfer to the provider. Payload { transferId }. */
export const TRANSFER_INITIATE_TOPIC = 'transfer.initiate';
/**
 * Outbox topic: ask the provider how a sent transfer ended. Payload { transferId, check }. The
 * checks start when a transfer is first sent, so one that never reached the provider is sent again.
 */
export const TRANSFER_VERIFY_TOPIC = 'transfer.verify';

/** First check 10 minutes after the provider accepts, then doubling, at most 6 hours apart. */
const FIRST_CHECK_DELAY_MS = 10 * 60 * 1000;
const MAX_CHECK_DELAY_MS = 6 * 60 * 60 * 1000;
/** About a day of checks; after that the transfer needs a person. */
export const MAX_TRANSFER_CHECKS = 8;

export function verifyDelayMs(check: number): number {
  return Math.min(FIRST_CHECK_DELAY_MS * 2 ** (check - 1), MAX_CHECK_DELAY_MS);
}

const SYSTEM_CONTEXT = { ip: null, userAgent: null };

export interface TransfersService {
  /** Outbox handler. Never pays twice: a transfer whose first request may have reached the provider is verified before it is sent again. */
  initiate(transferId: string): Promise<void>;
  /** Outbox handler: reconciles a sent transfer with the provider, then checks again later. */
  verify(transferId: string, check: number): Promise<void>;
  /** Applies what the provider says (webhook or answer). Says what it did. */
  apply(result: TransferResult): Promise<string>;
}

/**
 * Payouts to beneficiaries (FR-18). Each transfer's money is already reserved in clearing when
 * it is queued; this service settles it when the provider confirms, or returns it to the salary
 * account when the transfer fails or is reversed. Status only ever moves forward.
 */
export function createTransfersService(deps: {
  db: Database;
  provider: PaymentProvider;
  logger: Logger;
  webAppUrl: string;
}): TransfersService {
  const { db, provider, logger, webAppUrl } = deps;

  async function settle(tx: Executor, transfer: Transfer, feeMinor: bigint): Promise<void> {
    await insertLedgerPosting(
      tx,
      transferSettlementPosting({
        reference: `transfer:${transfer.id}:settled`,
        currency: transfer.currency,
        amountMinor: transfer.amountMinor,
        feeMinor,
        accounts: {
          clearing: await findOrCreatePlatformAccount(
            tx,
            'beneficiary_clearing',
            transfer.currency,
          ),
          settlement: await findOrCreatePlatformAccount(
            tx,
            'provider_settlement',
            transfer.currency,
          ),
          fees: await findOrCreatePlatformAccount(tx, 'fees', transfer.currency),
        },
      }),
    );
  }

  /** Posts the reversal of an earlier posting of this transfer, by reference. */
  async function reverse(tx: Executor, originalReference: string, reference: string) {
    const originalId = await findLedgerTransactionId(tx, originalReference);
    if (!originalId) throw new Error(`No ledger transaction ${originalReference} to reverse`);
    const original = await getLedgerTransaction(tx, originalId);
    await insertLedgerPosting(tx, reversalOf(original, reference));
  }

  async function refreshExecution(tx: Executor, executionId: string): Promise<void> {
    await lockExecution(tx, executionId);
    const status = executionStatus(await listAllocationStatuses(tx, executionId));
    await updateExecution(tx, executionId, {
      status,
      completedAt: status === 'pending' ? null : new Date(),
    });
  }

  /** Settled without a fee (the provider's first answer had none): book it when it is reported. */
  async function recordLateFee(
    tx: Executor,
    transfer: Transfer,
    feeMinor: bigint | null,
  ): Promise<string> {
    if (transfer.feeMinor !== null || feeMinor === null || feeMinor === 0n) {
      return 'transfer already successful';
    }
    await insertLedgerPosting(
      tx,
      transferFeePosting({
        reference: `transfer:${transfer.id}:fee`,
        currency: transfer.currency,
        feeMinor,
        accounts: {
          settlement: await findOrCreatePlatformAccount(
            tx,
            'provider_settlement',
            transfer.currency,
          ),
          fees: await findOrCreatePlatformAccount(tx, 'fees', transfer.currency),
        },
      }),
    );
    await updateTransfer(tx, transfer.id, { feeMinor });
    return 'transfer fee recorded';
  }

  async function scheduleCheck(tx: Executor, transferId: string, check: number): Promise<void> {
    await enqueueOutboxMessage(
      tx,
      TRANSFER_VERIFY_TOPIC,
      { transferId, check },
      { availableAt: new Date(Date.now() + verifyDelayMs(check)) },
    );
  }

  async function apply(result: TransferResult): Promise<string> {
    // Our references are transfer ids; anything else was not sent by PaySplit.
    if (!z.uuid().safeParse(result.reference).success) return 'unknown transfer';
    return db.transaction(async (tx) => {
      const transfer = await findTransferForUpdate(tx, result.reference);
      if (!transfer) return 'unknown transfer';
      const from = transfer.status;
      const to = result.state;
      if (from === 'successful' && to === 'successful') {
        return recordLateFee(tx, transfer, result.feeMinor);
      }
      if (!canMoveTransfer(from, to)) return `transfer already ${from}`;

      const allocation = await findAllocation(tx, transfer.allocationId);
      const reservation = `split:${allocation.executionId}:${allocation.ruleId}`;
      const now = new Date();
      await updateTransfer(tx, transfer.id, {
        status: to,
        providerTransferCode: result.providerTransferCode ?? transfer.providerTransferCode,
        feeMinor: result.feeMinor ?? transfer.feeMinor,
        failureReason: result.failureReason,
        completedAt: isFinalTransferState(to) ? now : null,
      });

      // Checks are already scheduled from the first send.
      if (to === 'pending') return 'transfer pending';
      if (to === 'successful') {
        // A fee seen while pending counts when the success arrives without one.
        await settle(tx, transfer, result.feeMinor ?? transfer.feeMinor ?? 0n);
        await updateAllocation(tx, allocation.id, { status: 'successful' });
      } else {
        // Failed or reversed: undo the payout if it had settled, then give the salary back,
        // under the salary account lock like every other move into or out of it.
        await findSalaryAccountForUpdate(tx, transfer.userId);
        if (from === 'successful') {
          await reverse(tx, `transfer:${transfer.id}:settled`, `transfer:${transfer.id}:unsettled`);
          if (await findLedgerTransactionId(tx, `transfer:${transfer.id}:fee`)) {
            await reverse(
              tx,
              `transfer:${transfer.id}:fee`,
              `transfer:${transfer.id}:fee_returned`,
            );
          }
        }
        await reverse(tx, reservation, `transfer:${transfer.id}:returned`);
        await updateAllocation(tx, allocation.id, { status: 'failed', allocatedMinor: 0n });
      }
      await refreshExecution(tx, allocation.executionId);
      await recordAuditEvent(tx, {
        action: to === 'successful' ? 'transfer.succeeded' : `transfer.${to}`,
        actorUserId: null,
        context: SYSTEM_CONTEXT,
        subjectType: 'transfer',
        subjectId: transfer.id,
        metadata: {
          userId: transfer.userId,
          from,
          amountMinor: transfer.amountMinor.toString(),
          currency: transfer.currency,
          bankCode: transfer.bankCode,
          accountLast4: transfer.accountNumber.slice(-4),
          providerTransferCode: result.providerTransferCode,
          failureReason: result.failureReason,
        },
      });
      const user = await findUserById(tx, transfer.userId);
      // A failed or reversed transfer needs the user to act, so that alert ignores the preference.
      if (user && to !== 'successful') {
        await enqueueEmail(tx, transferFailedEmail(user, transfer, webAppUrl));
      } else if (user?.activityEmails) {
        await enqueueEmail(tx, transferSucceededEmail(user, transfer, webAppUrl));
      }
      logger.info({ transferId: transfer.id, from, to }, 'Transfer status changed');
      return `transfer ${to}`;
    });
  }

  async function send(transfer: Transfer): Promise<TransferResult> {
    try {
      return await provider.initiateTransfer({
        reference: transfer.id,
        amountMinor: transfer.amountMinor,
        currency: transfer.currency,
        recipient: {
          name: transfer.accountName,
          bankCode: transfer.bankCode,
          accountNumber: transfer.accountNumber,
        },
        reason: transfer.narration,
      });
    } catch (error) {
      if (!(error instanceof PaymentRejectedError)) throw error;
      // A refusal can be the provider seeing our reference again: trust what it holds.
      const existing = await provider.verifyTransfer(transfer.id);
      if (existing) return existing;
      logger.warn({ transferId: transfer.id, err: error }, 'Provider refused a transfer');
      return {
        reference: transfer.id,
        state: 'failed',
        providerTransferCode: null,
        feeMinor: null,
        failureReason: error.message,
      };
    }
  }

  return {
    apply,

    async initiate(transferId) {
      const transfer = await findTransfer(db, transferId);
      if (transfer?.status !== 'queued') return;
      if (transfer.initiatedAt) {
        // An earlier attempt may have reached the provider: never send blind.
        const known = await provider.verifyTransfer(transfer.id);
        if (known) {
          await apply(known);
          return;
        }
      } else {
        // Checks start with the first send, so a transfer whose sending fails for good is
        // still reconciled (and sent again if the provider never got it).
        await db.transaction(async (tx) => {
          await updateTransfer(tx, transfer.id, { initiatedAt: new Date() });
          await scheduleCheck(tx, transfer.id, 1);
        });
      }
      await apply(await send(transfer));
    },

    async verify(transferId, check) {
      const transfer = await findTransfer(db, transferId);
      if (!transfer || isFinalTransferState(transfer.status)) return;
      const known = await provider.verifyTransfer(transfer.id);
      if (known) await apply(known);
      if (known && known.state !== 'pending') return;
      if (check >= MAX_TRANSFER_CHECKS) {
        logger.error(
          { transferId, checks: check, status: transfer.status, found: known !== null },
          'Transfer still unresolved after every check; reconcile it by hand',
        );
        return;
      }
      await db.transaction(async (tx) => {
        // Never reached the provider: send it again (initiate verifies first, so never twice).
        if (!known && transfer.status === 'queued') {
          await enqueueOutboxMessage(tx, TRANSFER_INITIATE_TOPIC, { transferId: transfer.id });
        }
        await scheduleCheck(tx, transfer.id, check + 1);
      });
    },
  };
}
