import type { TransactionStatus, TransactionType } from '../../../db/schema/index.js';

export const TRANSACTION_TYPE_LABELS: Record<TransactionType, string> = {
  salary_received: 'Salary received',
  test_pay_in: 'Test pay-in',
  wallet_allocation: 'Wallet allocation',
  wallet_withdrawal: 'Wallet to salary account',
  beneficiary_transfer: 'Beneficiary transfer',
  reversal: 'Reversal',
};

export const TRANSACTION_STATUS_LABELS: Record<TransactionStatus, string> = {
  pending: 'Pending',
  retrying: 'Retrying',
  successful: 'Successful',
  failed: 'Failed',
  reversed: 'Reversed',
};
