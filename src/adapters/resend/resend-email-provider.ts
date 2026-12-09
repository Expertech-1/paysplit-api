import type { EmailMessage, EmailProvider } from '../../ports/email-provider.js';

const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const REQUEST_TIMEOUT_MS = 10_000;

export interface ResendConfig {
  apiKey: string;
  from: string;
}

export function createResendEmailProvider(config: ResendConfig): EmailProvider {
  return {
    async send(message: EmailMessage, idempotencyKey: string) {
      const response = await fetch(RESEND_EMAILS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          from: config.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        // The response body can echo the recipient, so only the status is reported.
        throw new Error(`Resend rejected the email with HTTP ${response.status}`);
      }
    },
  };
}
