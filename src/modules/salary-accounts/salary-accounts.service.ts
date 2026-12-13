import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { salaryReceiptPosting } from '../../core/ledger/salary-receipt.js';
import type { Database, Executor } from '../../db/client.js';
import { withoutQueryParams } from '../../db/errors.js';
import type { SalaryAccount, SalaryReceipt, User } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError, unauthenticated } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { toMoney } from '../../openapi/common.js';
import {
  PaymentRejectedError,
  PaymentUnavailableError,
  type CollectionAccount,
  type CollectionAccountResult,
  type HolderIdentity,
  type PaymentEvent,
  type PaymentProvider,
} from '../../ports/payment-provider.js';
import { findAdminPayIn } from '../admin/admin-pay-ins.repository.js';
import { confirmAdminPayIn } from '../admin/admin-pay-ins.service.js';
import { recordAuditEvent } from '../audit/audit.repository.js';
import { findKycVerification } from '../kyc/kyc.repository.js';
import { assertKycApproved } from '../kyc/kyc.service.js';
import {
  createLedgerAccount,
  findOrCreatePlatformAccount,
  getLedgerAccountBalance,
  insertLedgerPosting,
} from '../ledger/ledger.repository.js';
import { enqueueEmail } from '../notifications/email-outbox.js';
import { enqueueOutboxMessage } from '../outbox/outbox.repository.js';
import { COUNTRIES, isCountryCode } from '../users/countries.js';
import { findUserById } from '../users/users.repository.js';
import { salaryAccountReadyEmail, salaryReceivedEmail } from './salary-accounts.emails.js';
import {
  findSalaryAccount,
  findSalaryAccountByCustomerForUpdate,
  findSalaryAccountForUpdate,
  findSalaryReceipt,
  insertSalaryAccount,
  insertSalaryReceipt,
  listActiveCustomerReferences,
  listSalaryReceipts,
  updateSalaryAccount,
} from './salary-accounts.repository.js';
import type { SalaryAccountDto } from './salary-accounts.schemas.js';

/**
 * Outbox topic: ask the provider how an account opening went. Payload { userId, reference,
 * check }. Queued with every opening, so a lost answer or a pending account is never forgotten.
 */
export const SALARY_ACCOUNT_CHECK_TOPIC = 'salary_account.check';

/** First check 30 seconds after asking, then doubling, at most 30 minutes apart. */
const FIRST_CHECK_DELAY_MS = 30 * 1000;
const MAX_CHECK_DELAY_MS = 30 * 60 * 1000;
/** About three hours of checks; a still pending account is then failed so the user can retry. */
export const MAX_ACCOUNT_CHECKS = 10;

export function accountCheckDelayMs(check: number): number {
  return Math.min(FIRST_CHECK_DELAY_MS * 2 ** (check - 1), MAX_CHECK_DELAY_MS);
}

const RECENT_RECEIPTS = 5;
const RECORDED = 'salary receipt recorded';
/** Work done by the system, not on behalf of a request. */
const SYSTEM_CONTEXT: RequestContext = { ip: null, userAgent: null };

type PayIn = Extract<PaymentEvent, { type: 'pay_in.succeeded' }>;
/** The events this service acts on: pay-ins. */
export type SalaryAccountEvent = PayIn;

export interface SalaryAccountService {
  get(userId: string): Promise<SalaryAccountDto>;
  /**
   * POST: opens the account at the provider (KYC approved only), with the identity number the
   * user verified, which is passed through and never stored. Safe to repeat.
   */
  request(
    userId: string,
    identity: HolderIdentity,
    context: RequestContext,
  ): Promise<SalaryAccountDto>;
  /** Outbox handler: asks the provider how an opening went. Idempotent. */
  check(userId: string, reference: string, check: number): Promise<void>;
  /** Applies a provider event and says what it did, for the event's record. */
  applyEvent(event: SalaryAccountEvent): Promise<string>;
  /**
   * Job: asks the provider for each active account's latest pay-ins and records new ones, for
   * when no webhook endpoint is configured. Returns how many were new. Idempotent.
   */
  pollPayIns(): Promise<number>;
}

export function createSalaryAccountService(deps: {
  db: Database;
  /** Undefined when payments are not configured: requests answer 503 and nothing is queued. */
  provider: PaymentProvider | undefined;
  logger: Logger;
  webAppUrl: string;
  /** Runs in the transaction that records a pay-in: queues its automatic split (FR-18). */
  onSalaryReceived: (tx: Executor, receipt: SalaryReceipt) => Promise<void>;
}): SalaryAccountService {
  const { db, provider, logger, webAppUrl, onSalaryReceived } = deps;

  function requireProvider(): PaymentProvider {
    if (!provider) {
      throw new AppError(
        'PAYMENTS_UNAVAILABLE',
        503,
        'Salary accounts are temporarily unavailable. Please try again later.',
      );
    }
    return provider;
  }

  async function toDto(account: SalaryAccount | undefined): Promise<SalaryAccountDto> {
    if (!account) {
      return { status: 'not_requested', account: null, balance: null, recentReceipts: [] };
    }
    // Salary owed to the user is a credit (negative) on their salary ledger account.
    const balance = -(await getLedgerAccountBalance(db, account.ledgerAccountId));
    const receipts = await listSalaryReceipts(db, account.userId, RECENT_RECEIPTS);
    // An account opened with an earlier provider (Paystack) no longer receives money, whatever
    // state it was left in: the user is asked to open one here, keeping balance and receipts.
    const status =
      provider && account.provider !== provider.name ? 'not_requested' : account.status;
    return {
      status,
      account:
        status === 'active' && account.accountNumber && account.accountName && account.bankName
          ? {
              accountNumber: account.accountNumber,
              accountName: account.accountName,
              bankName: account.bankName,
            }
          : null,
      balance: toMoney(balance, account.currency),
      recentReceipts: receipts.map(toReceiptDto),
    };
  }

  /**
   * Locked row in hand: makes the account pending under an opening reference and queues its
   * first check. A pending opening keeps its reference, so asking again repeats the same request
   * at the provider; a failed one (or one made with an earlier provider) starts a new one.
   */
  async function prepareOpening(
    tx: Executor,
    user: Pick<User, 'id' | 'country'>,
    payments: PaymentProvider,
  ): Promise<SalaryAccount> {
    if (!isCountryCode(user.country)) throw new Error('Salary account needs a supported country');
    const existing = await findSalaryAccountForUpdate(tx, user.id);
    // An account at an earlier provider no longer receives money: open one here instead.
    if (existing?.status === 'active' && existing.provider === payments.name) return existing;
    const reusable =
      existing?.status === 'pending' &&
      existing.provider === payments.name &&
      existing.customerReference !== null;
    if (existing && reusable) return existing;

    const customerReference = `paysplit_sa_${randomUUID()}`;
    const account = existing
      ? await updateSalaryAccount(tx, user.id, {
          provider: payments.name,
          status: 'pending',
          customerReference,
          providerAccountId: null,
          accountNumber: null,
          accountName: null,
          bankName: null,
          activatedAt: null,
          failureReason: null,
        })
      : await insertSalaryAccount(tx, {
          userId: user.id,
          provider: payments.name,
          currency: COUNTRIES[user.country].currency,
          ledgerAccountId: await createLedgerAccount(tx, {
            userId: user.id,
            kind: 'salary',
            currency: COUNTRIES[user.country].currency,
          }),
          status: 'pending',
          customerReference,
        });
    await queueCheck(tx, user.id, customerReference, 1);
    return account;
  }

  async function queueCheck(
    tx: Executor,
    userId: string,
    reference: string,
    check: number,
  ): Promise<void> {
    await enqueueOutboxMessage(
      tx,
      SALARY_ACCOUNT_CHECK_TOPIC,
      { userId, reference, check },
      { availableAt: new Date(Date.now() + accountCheckDelayMs(check)) },
    );
  }

  /**
   * The number must be of the type KYC verified and end in the digits it kept. KYC stores only
   * the last four, so this catches mistakes rather than proving the full number; the provider
   * checks the number against the account holder's name.
   */
  async function assertVerifiedIdentity(
    tx: Executor,
    userId: string,
    identity: HolderIdentity,
  ): Promise<void> {
    const kyc = await findKycVerification(tx, userId);
    if (kyc?.idType !== identity.type) {
      throw new AppError('VALIDATION_ERROR', 400, 'Some fields are invalid.', {
        idType: `Use the ${(kyc?.idType ?? 'ID').toUpperCase()} you verified your identity with.`,
      });
    }
    if (kyc.idLast4 !== identity.number.slice(-4)) {
      throw new AppError('VALIDATION_ERROR', 400, 'Some fields are invalid.', {
        idNumber: 'This is not the number you verified your identity with.',
      });
    }
  }

  /**
   * Applies what the provider said about an opening, if the account is still waiting on that
   * opening. `check` is set when the answer came from a check, which queues the next one.
   */
  async function settleOpening(
    userId: string,
    reference: string,
    result: CollectionAccountResult | null,
    check?: number,
  ): Promise<void> {
    await db.transaction(async (tx) => {
      const current = await findSalaryAccountForUpdate(tx, userId);
      if (current?.status !== 'pending' || current.customerReference !== reference) return;
      if (!result) {
        await fail(tx, current, 'The provider has no record of the request.');
      } else if (result.status === 'active') {
        await activate(tx, current, result.account);
      } else if (result.status === 'failed') {
        await fail(tx, current, result.reason);
      } else if (check !== undefined && check < MAX_ACCOUNT_CHECKS) {
        await queueCheck(tx, userId, reference, check + 1);
      } else if (check !== undefined) {
        await fail(tx, current, 'The provider did not open the account in time.');
      }
    });
  }

  /** Locked row in hand: saves the account details and tells the user, once. */
  async function activate(
    tx: Executor,
    current: SalaryAccount,
    account: CollectionAccount,
  ): Promise<void> {
    if (current.status === 'active') return;
    if (account.currency !== current.currency) {
      throw new Error(
        `Provider opened a ${account.currency} account for a ${current.currency} user`,
      );
    }
    await updateSalaryAccount(tx, current.userId, {
      status: 'active',
      providerAccountId: account.providerAccountId,
      accountNumber: account.accountNumber,
      accountName: account.accountName,
      bankName: account.bankName,
      failureReason: null,
      activatedAt: new Date(),
    });
    await recordAuditEvent(tx, {
      action: 'salary_account.activated',
      actorUserId: null,
      context: SYSTEM_CONTEXT,
      subjectType: 'salary_account',
      subjectId: current.userId,
      metadata: { provider: current.provider, bankName: account.bankName },
    });
    const user = await findUserById(tx, current.userId);
    if (user) await enqueueEmail(tx, salaryAccountReadyEmail(user, account.bankName, webAppUrl));
  }

  async function fail(tx: Executor, current: SalaryAccount, reason: string): Promise<void> {
    if (current.status === 'active') return;
    await updateSalaryAccount(tx, current.userId, { status: 'failed', failureReason: reason });
    await recordAuditEvent(tx, {
      action: 'salary_account.failed',
      actorUserId: null,
      context: SYSTEM_CONTEXT,
      subjectType: 'salary_account',
      subjectId: current.userId,
      metadata: { provider: current.provider, reason },
    });
  }

  async function recordPayIn(event: PayIn): Promise<string> {
    const payments = requireProvider();
    return db.transaction(async (tx) => {
      // A test pay-in names its user through our own record of it, never the event alone. The
      // provider key is shared with other products, so a reference that is not ours is ignored.
      const testPayIn =
        event.origin === 'admin_test' && z.uuid().safeParse(event.customerReference).success
          ? await findAdminPayIn(tx, event.customerReference)
          : undefined;
      if (event.origin === 'admin_test' && !testPayIn) {
        logger.warn({ reference: event.customerReference }, 'Test pay-in that is not ours');
        return 'no admin pay-in for reference';
      }
      // The lock serialises every pay-in (and later every split) for this user.
      const account = testPayIn
        ? await findSalaryAccountForUpdate(tx, testPayIn.userId)
        : await findSalaryAccountByCustomerForUpdate(tx, payments.name, event.customerReference);
      if (!account) {
        logger.warn(
          { provider: payments.name, reference: event.reference },
          'Pay-in into an account that is not ours',
        );
        return 'no salary account for customer';
      }
      if (await findSalaryReceipt(tx, payments.name, event.reference)) {
        return 'duplicate pay-in';
      }
      if (event.currency !== account.currency) {
        throw new Error(`Pay-in in ${event.currency} for a ${account.currency} salary account`);
      }
      const ledgerTransactionId = await insertLedgerPosting(
        tx,
        salaryReceiptPosting({
          reference: `salary_receipt:${payments.name}:${event.reference}`,
          currency: event.currency,
          amountMinor: event.amountMinor,
          feeMinor: event.feeMinor,
          accounts: {
            salary: account.ledgerAccountId,
            settlement: await findOrCreatePlatformAccount(
              tx,
              'provider_settlement',
              event.currency,
            ),
            fees: await findOrCreatePlatformAccount(tx, 'fees', event.currency),
          },
        }),
      );
      const receipt = await insertSalaryReceipt(tx, {
        userId: account.userId,
        provider: payments.name,
        providerReference: event.reference,
        amountMinor: event.amountMinor,
        feeMinor: event.feeMinor,
        currency: event.currency,
        senderName: event.senderName,
        senderBank: event.senderBank,
        narration: event.narration,
        paidAt: event.paidAt,
        origin: event.origin,
        ledgerTransactionId,
      });
      if (testPayIn) await confirmAdminPayIn(tx, testPayIn.id, receipt);
      await recordAuditEvent(tx, {
        action: 'salary.received',
        actorUserId: null,
        context: SYSTEM_CONTEXT,
        subjectType: 'salary_receipt',
        subjectId: receipt.id,
        metadata: {
          userId: account.userId,
          provider: payments.name,
          reference: event.reference,
          origin: event.origin,
          amountMinor: event.amountMinor.toString(),
          currency: event.currency,
        },
      });
      const user = await findUserById(tx, account.userId);
      if (user?.activityEmails) await enqueueEmail(tx, salaryReceivedEmail(user, event, webAppUrl));
      await onSalaryReceived(tx, receipt);
      return RECORDED;
    });
  }

  return {
    async get(userId) {
      return toDto(await findSalaryAccount(db, userId));
    },

    async request(userId, identity, context) {
      const payments = requireProvider();
      const { user, account } = await db.transaction(async (tx) => {
        const user = await findUserById(tx, userId);
        if (!user) throw unauthenticated();
        await assertKycApproved(tx, userId);
        await assertVerifiedIdentity(tx, userId, identity);
        const account = await prepareOpening(tx, user, payments);
        await recordAuditEvent(tx, {
          action: 'salary_account.requested',
          actorUserId: userId,
          context,
          subjectType: 'salary_account',
          subjectId: userId,
          metadata: { provider: payments.name, idType: identity.type },
        });
        return { user, account };
      });
      const reference = account.customerReference;
      if (account.status !== 'pending' || !reference) return toDto(account);

      // The provider call runs outside any transaction so no row lock waits on the network. The
      // check queued with the opening covers an answer lost here.
      let result: CollectionAccountResult | null;
      try {
        result = await payments.openCollectionAccount({
          reference,
          userId,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          identity,
        });
      } catch (error) {
        if (error instanceof PaymentUnavailableError) {
          logger.warn({ userId, err: error }, 'Salary account opening unanswered; a check follows');
          return toDto(await findSalaryAccount(db, userId));
        }
        if (!(error instanceof PaymentRejectedError)) throw error;
        // A refusal can be the provider seeing our reference again: trust what it holds. If
        // that question goes unanswered too, the queued check settles it.
        const known = await payments
          .findCollectionAccount(reference)
          .catch((lookupError: unknown) => {
            if (lookupError instanceof PaymentUnavailableError) return undefined;
            throw lookupError;
          });
        if (known === undefined) return toDto(await findSalaryAccount(db, userId));
        if (!known)
          logger.warn({ userId, err: error }, 'Provider refused to open a salary account');
        result = known ?? { status: 'failed', reason: error.message };
      }
      await settleOpening(userId, reference, result);
      return toDto(await findSalaryAccount(db, userId));
    },

    async check(userId, reference, check) {
      const payments = requireProvider();
      const account = await findSalaryAccount(db, userId);
      if (account?.status !== 'pending' || account.customerReference !== reference) return;
      await settleOpening(
        userId,
        reference,
        await payments.findCollectionAccount(reference),
        check,
      );
    },

    applyEvent(event) {
      return recordPayIn(event);
    },

    async pollPayIns() {
      const payments = requireProvider();
      let recorded = 0;
      for (const reference of await listActiveCustomerReferences(db, payments.name)) {
        try {
          // Oldest first, so receipts (and their automatic split) follow the order money arrived.
          const payIns = (await payments.listCollectionAccountPayIns(reference)).reverse();
          for (const payIn of payIns) {
            if ((await recordPayIn(payIn)) === RECORDED) recorded += 1;
          }
        } catch (error) {
          // One account's failure must not stop the others; the next poll tries it again.
          logger.warn(
            { err: withoutQueryParams(error), reference },
            'Could not poll a salary account for pay-ins',
          );
        }
      }
      return recorded;
    },
  };
}

function toReceiptDto(receipt: SalaryReceipt) {
  return {
    id: receipt.id,
    amount: toMoney(receipt.amountMinor, receipt.currency),
    senderName: receipt.senderName,
    senderBank: receipt.senderBank,
    narration: receipt.narration,
    paidAt: receipt.paidAt.toISOString(),
    origin: receipt.origin,
  };
}
