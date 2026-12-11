import type { EmailMessage } from '../../ports/email-provider.js';
import type { KycFailure } from '../../db/schema/index.js';

interface Recipient {
  email: string;
  firstName: string;
}

export function kycApprovedEmail(to: Recipient, webAppUrl: string): EmailMessage {
  return {
    to: to.email,
    subject: 'Your identity is verified',
    text: [
      `Hi ${to.firstName},`,
      '',
      'Your identity verification is approved. You can now use every PaySplit feature available to you.',
      `${webAppUrl}/dashboard`,
    ].join('\n'),
  };
}

const FAILURE_TEXT: Record<KycFailure, string> = {
  identity_not_verified:
    'We could not verify the identity number you entered. Check it and try again, or use another accepted ID.',
  liveness_failed:
    'Your selfie did not pass the liveness check. Try again in good light, facing the camera.',
};

export function kycActionRequiredEmail(
  to: Recipient,
  failure: KycFailure,
  webAppUrl: string,
): EmailMessage {
  return {
    to: to.email,
    subject: 'Action needed to finish verifying your identity',
    text: [`Hi ${to.firstName},`, '', FAILURE_TEXT[failure], `${webAppUrl}/verify`].join('\n'),
  };
}
