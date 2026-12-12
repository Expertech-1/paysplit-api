import { z } from 'zod';
import { salaryReceiptPosting } from '../../core/ledger/salary-receipt.js';
import type { Database, Executor } from '../../db/client.js';
import type { SalaryAccount, SalaryReceipt, User } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError, unauthenticated } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { toMoney } from '../../openapi/common.js';
import {
  PaymentRejectedError,
  type CollectionAccount,
  type PaymentEvent,
  type PaymentProvider,
} from '../../ports/payment-provider.js';
import { findAdminPayIn } from '../admin/admin-pay-ins.repository.js';
import { confirmAdminPayIn } from '../admin/admin-pay-ins.service.js';
import { recordAuditEvent } from '../audit/audit.repository.js';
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
  listSalaryReceipts,
  updateSalaryAccount,
} from './salary-accounts.repository.js';
import type { SalaryAccountDto } from './salary-accounts.schemas.js';

/** Outbox topic: open the user's account at the provider. Payload { userId }. */
export const SALARY_ACCOUNT_OPEN_TOPIC = 'salary_account.open';

const RECENT_RECEIPTS = 5;
/** Work done by the system, not on behalf of a request. */
const SYSTEM_CONTEXT: RequestContext = { ip: null, userAgent: null };

type PayIn = Extract<PaymentEvent, { type: 'pay_in.succeeded' }>;
/** The events this service acts on: salary account and pay-in events. */
export type SalaryAccountEvent = Exclude<
  PaymentEvent,
  { type: 'ignored' } | { type: 'transfer.updated' }
>;

export interface SalaryAccountService {
  get(userId: string): Promise<SalaryAccountDto>;
  /** POST: asks the provider for the account (KYC approved only). Safe to repeat. */
  request(userId: string, context: RequestContext): Promise<SalaryAccountDto>;
  /**
   * Queues the account inside the transaction that approves KYC. Without a payment provider it
   * only logs, so approval never fails on it; the user can ask again with POST later.
   */
  requestAfterKyc(tx: Executor, user: Pick<User, 'id' | 'country'>): Promise<void>;
  /** Outbox handler: opens the account at the provider. Idempotent. */
  open(userId: string): Promise<void>;
  /** Applies a provider event and says what it did, for the event's record. */
  applyEvent(event: SalaryAccountEvent): Promise<string>;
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
    return {
      status: account.status,
      account:
        account.status === 'active' &&
        account.accountNumber &&
        account.accountName &&
        account.bankName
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

  async function queue(tx: Executor, user: Pick<User, 'id' | 'country'>): Promise<void> {
    const payments = requireProvider();
    if (!isCountryCode(user.country)) throw new Error('Salary account needs a supported country');
    const existing = await findSalaryAccountForUpdate(tx, user.id);
    if (existing?.status === 'active') return;
    if (!existing) {
      const currency = COUNTRIES[user.country].currency;
      const ledgerAccountId = await createLedgerAccount(tx, {
        userId: user.id,
        kind: 'salary',
        currency,
      });
      await insertSalaryAccount(tx, {
        userId: user.id,
        provider: payments.name,
        currency,
        ledgerAccountId,
        status: 'pending',
      });
    } else if (existing.status === 'failed') {
      await updateSalaryAccount(tx, user.id, { status: 'pending', failureReason: null });
    }
    await enqueueOutboxMessage(tx, SALARY_ACCOUNT_OPEN_TOPIC, { userId: user.id });
  }

  /** Locked row in hand: saves the account details and tells the user, once. */
  async function activate(
    tx: Executor,
    current: SalaryAccount,
    customerReference: string,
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
      customerReference,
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
      // A test pay-in names its user through our own record of it, never the event alone.
      const testPayIn =
        event.origin === 'admin_test' && z.uuid().safeParse(event.reference).success
          ? await findAdminPayIn(tx, event.reference)
          : undefined;
      if (event.origin === 'admin_test' && !testPayIn) {
        logger.error({ reference: event.reference }, 'Test pay-in webhook with no admin pay-in');
        return 'no admin pay-in for reference';
      }
      // The lock serialises every pay-in (and later every split) for this user.
      const account = testPayIn
        ? await findSalaryAccountForUpdate(tx, testPayIn.userId)
        : await findSalaryAccountByCustomerForUpdate(tx, payments.name, event.customerReference);
      if (!account) {
        logger.error(
          { provider: payments.name, reference: event.reference },
          'Pay-in for a customer with no salary account',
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
      return 'salary receipt recorded';
    });
  }

  async function onAccountEvent(
    customerReference: string,
    apply: (tx: Executor, account: SalaryAccount) => Promise<void>,
  ): Promise<string> {
    const payments = requireProvider();
    return db.transaction(async (tx) => {
      const account = await findSalaryAccountByCustomerForUpdate(
        tx,
        payments.name,
        customerReference,
      );
      if (!account) return 'no salary account for customer';
      await apply(tx, account);
      return 'salary account event applied';
    });
  }

  return {
    async get(userId) {
      return toDto(await findSalaryAccount(db, userId));
    },

    async request(userId, context) {
      requireProvider();
      await db.transaction(async (tx) => {
        const user = await findUserById(tx, userId);
        if (!user) throw unauthenticated();
        await assertKycApproved(tx, userId);
        await queue(tx, user);
        await recordAuditEvent(tx, {
          action: 'salary_account.requested',
          actorUserId: userId,
          context,
          subjectType: 'salary_account',
          subjectId: userId,
        });
      });
      return toDto(await findSalaryAccount(db, userId));
    },

    async requestAfterKyc(tx, user) {
      if (!provider) {
        logger.warn({ userId: user.id }, 'Payments not configured: salary account not requested');
        return;
      }
      await queue(tx, user);
    },

    async open(userId) {
      const payments = requireProvider();
      const account = await findSalaryAccount(db, userId);
      if (account?.status !== 'pending') return;
      const user = await findUserById(db, userId);
      if (!user?.phoneNumber) throw new Error('Salary account holder has no phone number');

      // The provider call runs outside any transaction so no row lock waits on the network.
      let result;
      try {
        result = await payments.openCollectionAccount({
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          phoneNumber: user.phoneNumber,
        });
      } catch (error) {
        if (!(error instanceof PaymentRejectedError)) throw error;
        logger.warn({ userId, err: error }, 'Provider refused to open a salary account');
        await db.transaction(async (tx) => {
          const current = await findSalaryAccountForUpdate(tx, userId);
          if (current) await fail(tx, current, error.message);
        });
        return;
      }

      await db.transaction(async (tx) => {
        const current = await findSalaryAccountForUpdate(tx, userId);
        if (!current || current.status === 'active') return;
        if (result.status === 'active') {
          await activate(tx, current, result.customerReference, result.account);
        } else {
          await updateSalaryAccount(tx, userId, { customerReference: result.customerReference });
        }
      });
    },

    async applyEvent(event) {
      switch (event.type) {
        case 'pay_in.succeeded':
          return recordPayIn(event);
        case 'collection_account.assigned':
          return onAccountEvent(event.customerReference, (tx, account) =>
            activate(tx, account, event.customerReference, event.account),
          );
        case 'collection_account.failed':
          return onAccountEvent(event.customerReference, (tx, account) =>
            fail(tx, account, event.reason),
          );
      }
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
