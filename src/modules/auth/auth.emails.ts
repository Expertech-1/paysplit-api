import type { EmailMessage } from '../../ports/email-provider.js';
import type { RequestContext } from '../../http/request-context.js';

interface Recipient {
  email: string;
  firstName: string;
}

export function verificationEmail(to: Recipient, link: string): EmailMessage {
  return {
    to: to.email,
    subject: 'Verify your PaySplit email',
    text: [
      `Hi ${to.firstName},`,
      '',
      'Confirm your email address to finish setting up PaySplit:',
      link,
      '',
      'This link expires in 24 hours. If you did not create a PaySplit account, ignore this email.',
    ].join('\n'),
  };
}

export function passwordResetEmail(to: Recipient, link: string): EmailMessage {
  return {
    to: to.email,
    subject: 'Reset your PaySplit password',
    text: [
      `Hi ${to.firstName},`,
      '',
      'Use this link to choose a new password:',
      link,
      '',
      'It expires in 30 minutes and works once. If you did not ask for a reset, ignore this email; your password has not changed.',
    ].join('\n'),
  };
}

export function newLoginEmail(to: Recipient, context: RequestContext, at: Date): EmailMessage {
  return {
    to: to.email,
    subject: 'New sign-in to your PaySplit account',
    text: [
      `Hi ${to.firstName},`,
      '',
      `Your account was signed in to at ${at.toISOString()}.`,
      `IP address: ${context.ip ?? 'unknown'}`,
      `Device: ${context.userAgent ?? 'unknown'}`,
      '',
      'If this was not you, reset your password now. Resetting signs out every device.',
    ].join('\n'),
  };
}

export function passwordChangedEmail(to: Recipient, at: Date): EmailMessage {
  return {
    to: to.email,
    subject: 'Your PaySplit password was changed',
    text: [
      `Hi ${to.firstName},`,
      '',
      `Your password was changed at ${at.toISOString()} and every device was signed out.`,
      '',
      'If this was not you, reset your password now and contact support.',
    ].join('\n'),
  };
}
