import { formatMinor } from '../../core/money/money.js';
import type { EmailMessage } from '../../ports/email-provider.js';

interface Recipient {
  email: string;
  firstName: string;
}

export function salaryAccountReadyEmail(
  to: Recipient,
  bankName: string,
  webAppUrl: string,
): EmailMessage {
  return {
    to: to.email,
    subject: 'Your PaySplit salary account is ready',
    text: [
      `Hi ${to.firstName},`,
      '',
      `Your dedicated salary account at ${bankName} is ready. Open PaySplit to see and copy the account details for your employer.`,
      `${webAppUrl}/dashboard`,
    ].join('\n'),
  };
}

export function salaryReceivedEmail(
  to: Recipient,
  receipt: { amountMinor: bigint; currency: string; senderName: string | null },
  webAppUrl: string,
): EmailMessage {
  const from = receipt.senderName ? ` from ${receipt.senderName}` : '';
  return {
    to: to.email,
    subject: 'Salary received',
    text: [
      `Hi ${to.firstName},`,
      '',
      `${formatMinor(receipt.amountMinor, receipt.currency)} arrived in your PaySplit salary account${from}.`,
      `${webAppUrl}/dashboard`,
    ].join('\n'),
  };
}
