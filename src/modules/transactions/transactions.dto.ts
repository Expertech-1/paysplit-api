import { toMoney } from '../../openapi/common.js';
import type { TransactionRow } from './transactions.repository.js';
import type { TransactionDto, TransactionSummaryDto } from './transactions.schemas.js';

type Party = TransactionSummaryDto['source'];

const SALARY_ACCOUNT: Party = {
  type: 'salary_account',
  id: null,
  name: 'Salary account',
  detail: null,
};

/** Account numbers are never shown in full (PII rule). */
export function maskAccountNumber(accountNumber: string): string {
  return `••••${accountNumber.slice(-4)}`;
}

function walletParty(row: TransactionRow): Party {
  const { transaction, wallet, allocation } = row;
  return {
    type: 'wallet',
    id: transaction.walletId,
    // The split's copy keeps the name the wallet had when the money moved.
    name: allocation?.destinationName ?? wallet?.name ?? 'Wallet',
    detail: null,
  };
}

function beneficiaryParty(row: TransactionRow): Party {
  const { transaction, transfer, allocation } = row;
  return {
    type: 'beneficiary',
    id: transaction.beneficiaryId,
    name: allocation?.destinationName ?? transfer?.accountName ?? 'Beneficiary',
    detail: transfer ? `${transfer.bankName} ${maskAccountNumber(transfer.accountNumber)}` : null,
  };
}

function senderParty(row: TransactionRow): Party {
  const { receipt } = row;
  if (row.transaction.type === 'test_pay_in') {
    return { type: 'external', id: null, name: 'PaySplit test pay-in', detail: null };
  }
  return {
    type: 'external',
    id: null,
    name: receipt?.senderName ?? 'Bank transfer',
    detail: receipt?.senderBank ?? null,
  };
}

/** Where the money came from and went, from the user's point of view. */
function parties(row: TransactionRow): { source: Party; destination: Party } {
  switch (row.transaction.type) {
    case 'salary_received':
    case 'test_pay_in':
      return { source: senderParty(row), destination: SALARY_ACCOUNT };
    case 'wallet_allocation':
      return { source: SALARY_ACCOUNT, destination: walletParty(row) };
    case 'wallet_withdrawal':
      return { source: walletParty(row), destination: SALARY_ACCOUNT };
    case 'beneficiary_transfer':
      return { source: SALARY_ACCOUNT, destination: beneficiaryParty(row) };
    case 'reversal':
      return { source: beneficiaryParty(row), destination: SALARY_ACCOUNT };
  }
}

function category(row: TransactionRow): string | null {
  const { type } = row.transaction;
  if (type === 'salary_received' || type === 'test_pay_in') return 'salary';
  return row.wallet?.category ?? row.beneficiaryCategory ?? null;
}

function description(row: TransactionRow, destination: Party, source: Party): string {
  const { transaction } = row;
  switch (transaction.type) {
    case 'salary_received':
      return `Salary from ${source.name}`;
    case 'test_pay_in':
      return 'Test pay-in (not real salary)';
    case 'reversal':
      return `Returned from ${source.name}`;
    default:
      return transaction.description ?? `To ${destination.name}`;
  }
}

function direction(netMinor: bigint): TransactionSummaryDto['direction'] {
  if (netMinor > 0n) return 'in';
  if (netMinor < 0n) return 'out';
  return 'internal';
}

export function toTransactionSummary(row: TransactionRow): TransactionSummaryDto {
  const { transaction } = row;
  const { source, destination } = parties(row);
  return {
    id: transaction.id,
    type: transaction.type,
    status: transaction.status,
    direction: direction(transaction.netMinor),
    amount: toMoney(transaction.amountMinor, transaction.currency),
    description: description(row, destination, source),
    category: category(row),
    source,
    destination,
    receiptAvailable: transaction.status === 'successful',
    createdAt: transaction.createdAt.toISOString(),
  };
}

/** What a user can do about a transaction that is not (yet) successful (FR-23). */
function statusNote(row: TransactionRow): string | null {
  const { transaction, transfer } = row;
  switch (transaction.status) {
    case 'successful':
      return null;
    case 'pending':
      return 'Waiting for the bank to confirm this transfer. You do not need to do anything.';
    case 'retrying':
      return 'Sending to the bank. If the bank does not answer clearly, we check with it and send again only if it never got the transfer, so it is never paid twice. You do not need to do anything.';
    case 'failed': {
      const reason = transfer?.failureReason ? `The bank said: ${transfer.failureReason}. ` : '';
      return `${reason}The money is back in your salary account. Check the beneficiary's bank details, then use Run Now to try again.`;
    }
    case 'reversed':
      return "The bank reversed this transfer and the money is back in your salary account. Check the beneficiary's bank details, then use Run Now to try again.";
  }
}

function providerReference(row: TransactionRow): string | null {
  return row.receipt?.providerReference ?? row.transfer?.providerTransferCode ?? null;
}

function fee(row: TransactionRow): TransactionDto['fee'] {
  const { receipt, transfer, transaction } = row;
  if (transaction.type === 'reversal') return null;
  const feeMinor = receipt?.feeMinor ?? transfer?.feeMinor ?? null;
  return feeMinor === null || feeMinor === 0n ? null : toMoney(feeMinor, transaction.currency);
}

function completedAt(row: TransactionRow): Date | null {
  const { transaction, transfer, receipt } = row;
  if (transaction.type === 'beneficiary_transfer') return transfer?.completedAt ?? null;
  return receipt?.paidAt ?? transaction.createdAt;
}

export function toTransactionDto(row: TransactionRow): TransactionDto {
  const { allocation, receipt, transfer, transaction } = row;
  return {
    ...toTransactionSummary(row),
    providerReference: providerReference(row),
    fee: fee(row),
    statusNote: statusNote(row),
    split: allocation && {
      executionId: allocation.executionId,
      ruleId: allocation.ruleId,
      ruleName: allocation.ruleName,
    },
    relatedTransactionId: transaction.relatedTransactionId,
    narration: transfer?.narration ?? receipt?.narration ?? null,
    completedAt: completedAt(row)?.toISOString() ?? null,
  };
}
