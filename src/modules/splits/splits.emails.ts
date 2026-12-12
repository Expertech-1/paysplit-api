import { formatMinor } from '../../core/money/money.js';
import type { Transfer } from '../../db/schema/index.js';
import type { EmailMessage } from '../../ports/email-provider.js';

interface Recipient {
  email: string;
  firstName: string;
}

type TransferFacts = Pick<Transfer, 'id' | 'amountMinor' | 'currency' | 'accountName' | 'bankName'>;

/** FR-24: receipt for a successful disbursement. Only the last digits of the account appear. */
export function transferSucceededEmail(
  to: Recipient,
  transfer: TransferFacts,
  webAppUrl: string,
): EmailMessage {
  return {
    to: to.email,
    subject: 'Transfer sent',
    text: [
      `Hi ${to.firstName},`,
      '',
      `${formatMinor(transfer.amountMinor, transfer.currency)} reached ${transfer.accountName} at ${transfer.bankName}.`,
      `Reference: ${transfer.id}`,
      `${webAppUrl}/splits`,
    ].join('\n'),
  };
}

/** FR-24: failed-transfer alert. The money is back in the salary account. */
export function transferFailedEmail(
  to: Recipient,
  transfer: TransferFacts,
  webAppUrl: string,
): EmailMessage {
  return {
    to: to.email,
    subject: 'A transfer did not go through',
    text: [
      `Hi ${to.firstName},`,
      '',
      `Your transfer of ${formatMinor(transfer.amountMinor, transfer.currency)} to ${transfer.accountName} at ${transfer.bankName} did not go through. The money is back in your PaySplit salary account.`,
      'Check the beneficiary details, then use Run Now to try again.',
      `Reference: ${transfer.id}`,
      `${webAppUrl}/splits`,
    ].join('\n'),
  };
}
