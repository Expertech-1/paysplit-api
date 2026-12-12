import { formatMinor } from '../../core/money/money.js';
import type { EmailMessage } from '../../ports/email-provider.js';
import type { SalaryReceiptOrigin } from '../../db/schema/index.js';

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
  receipt: {
    amountMinor: bigint;
    currency: string;
    senderName: string | null;
    origin: SalaryReceiptOrigin;
  },
  webAppUrl: string,
): EmailMessage {
  const amount = formatMinor(receipt.amountMinor, receipt.currency);
  if (receipt.origin === 'admin_test') {
    return {
      to: to.email,
      subject: 'Test pay-in received',
      text: [
        `Hi ${to.firstName},`,
        '',
        `A PaySplit test pay-in of ${amount} arrived in your salary account. It is test money, not a salary payment.`,
        `${webAppUrl}/dashboard`,
      ].join('\n'),
    };
  }
  const from = receipt.senderName ? ` from ${receipt.senderName}` : '';
  return {
    to: to.email,
    subject: 'Salary received',
    text: [
      `Hi ${to.firstName},`,
      '',
      `${amount} arrived in your PaySplit salary account${from}.`,
      `${webAppUrl}/dashboard`,
    ].join('\n'),
  };
}
