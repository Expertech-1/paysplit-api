import { runningBalances, statementTotals } from '../../core/ledger/statement.js';
import { endOfLagosDay, startOfLagosDay } from '../../core/time/lagos.js';
import type { Database } from '../../db/client.js';
import { AppError } from '../../lib/errors.js';
import { findSalaryAccount } from '../salary-accounts/salary-accounts.repository.js';
import { findUserById } from '../users/users.repository.js';
import { renderReceiptPdf } from './documents/receipt-pdf.js';
import type { Statement, StatementLine } from './documents/statement.js';
import { renderStatementCsv } from './documents/statement-csv.js';
import { renderStatementPdf } from './documents/statement-pdf.js';
import { maskAccountNumber, toTransactionDto, toTransactionSummary } from './transactions.dto.js';
import {
  findTransaction,
  getUserBalanceBefore,
  listTransactions,
  listTransactionsBetween,
  type TransactionRow,
} from './transactions.repository.js';
import type {
  ListTransactionsQuery,
  StatementQuery,
  TransactionDto,
  TransactionSummaryDto,
} from './transactions.schemas.js';

/** Most transactions one statement holds; a busier period must be split into shorter ones. */
export const STATEMENT_MAX_TRANSACTIONS = 5000;

export interface DownloadableFile {
  filename: string;
  contentType: string;
  body: Buffer | string;
}

export interface TransactionsService {
  list(
    userId: string,
    query: ListTransactionsQuery,
  ): Promise<{ transactions: TransactionSummaryDto[]; total: number }>;
  get(userId: string, id: string): Promise<TransactionDto>;
  /** A PDF receipt for a successful transaction (409 RECEIPT_UNAVAILABLE otherwise). */
  receipt(userId: string, id: string): Promise<DownloadableFile>;
  statement(userId: string, query: StatementQuery): Promise<DownloadableFile>;
}

/**
 * Transaction history, receipts and statements (FR-22/23). Read-only: everything comes from the
 * ledger and the records behind it, scoped to the caller, so documents match the books.
 */
export function createTransactionsService(deps: {
  db: Database;
  now?: () => Date;
}): TransactionsService {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());

  async function findOwn(userId: string, id: string): Promise<TransactionRow> {
    const row = await findTransaction(db, userId, id);
    if (!row) throw new AppError('NOT_FOUND', 404, 'This transaction does not exist.');
    return row;
  }

  async function buildStatement(userId: string, query: StatementQuery): Promise<Statement> {
    const from = startOfLagosDay(query.from);
    const to = endOfLagosDay(query.to);
    const [user, salaryAccount, openingMinor, rows] = await Promise.all([
      findUserById(db, userId),
      findSalaryAccount(db, userId),
      getUserBalanceBefore(db, userId, query.currency, from),
      listTransactionsBetween(db, userId, {
        currency: query.currency,
        from,
        to,
        limit: STATEMENT_MAX_TRANSACTIONS + 1,
      }),
    ]);
    if (!user) throw new AppError('UNAUTHENTICATED', 401, 'Please sign in again.');
    if (rows.length > STATEMENT_MAX_TRANSACTIONS) {
      throw new AppError('VALIDATION_ERROR', 400, 'Some fields are invalid.', {
        to: 'This period has too many transactions for one statement. Choose a shorter period.',
      });
    }

    const netMinors = rows.map((row) => row.transaction.netMinor);
    const balances = runningBalances(openingMinor, netMinors);
    const lines: StatementLine[] = rows.map((row, index) => ({
      transaction: toTransactionSummary(row),
      netMinor: row.transaction.netMinor,
      balanceAfterMinor: balances[index] ?? openingMinor,
    }));
    const accountNumber = salaryAccount?.accountNumber;
    return {
      holder: { name: `${user.firstName} ${user.lastName}`, email: user.email },
      salaryAccount:
        salaryAccount?.bankName && accountNumber
          ? {
              bankName: salaryAccount.bankName,
              maskedAccountNumber: maskAccountNumber(accountNumber),
            }
          : null,
      currency: query.currency,
      from: query.from,
      to: query.to,
      generatedAt: now(),
      totals: statementTotals(openingMinor, netMinors),
      lines,
    };
  }

  return {
    async list(userId, query) {
      const { rows, total } = await listTransactions(db, userId, {
        ...query,
        from: query.from ? startOfLagosDay(query.from) : undefined,
        to: query.to ? endOfLagosDay(query.to) : undefined,
      });
      return { transactions: rows.map(toTransactionSummary), total };
    },

    async get(userId, id) {
      return toTransactionDto(await findOwn(userId, id));
    },

    async receipt(userId, id) {
      const transaction = toTransactionDto(await findOwn(userId, id));
      if (!transaction.receiptAvailable) {
        throw new AppError(
          'RECEIPT_UNAVAILABLE',
          409,
          'A receipt is available once the transaction is successful.',
        );
      }
      return {
        filename: `paysplit-receipt-${transaction.id}.pdf`,
        contentType: 'application/pdf',
        body: await renderReceiptPdf(transaction, now()),
      };
    },

    async statement(userId, query) {
      const statement = await buildStatement(userId, query);
      const filename = `paysplit-statement-${query.from}-to-${query.to}.${query.format}`;
      return query.format === 'csv'
        ? { filename, contentType: 'text/csv; charset=utf-8', body: renderStatementCsv(statement) }
        : { filename, contentType: 'application/pdf', body: await renderStatementPdf(statement) };
    },
  };
}
