import type { EmailMessage, EmailProvider } from '../../ports/email-provider.js';

/** ZeptoMail's email API: the same account and token as its SMTP service, over HTTPS. */
const ZEPTOMAIL_EMAIL_URL = 'https://api.zeptomail.com/v1.1/email';
const REQUEST_TIMEOUT_MS = 10_000;

export interface ZeptomailConfig {
  /** The mail agent's send mail token (the SMTP password). */
  token: string;
  fromAddress: string;
  fromName: string;
}

/**
 * Sends through ZeptoMail over HTTPS, because the API host (Render free) blocks outbound SMTP
 * ports. ZeptoMail has no idempotency key: the outbox delivers at least once, and the key goes
 * out as a header so a rare duplicate can be traced.
 */
export function createZeptomailEmailProvider(config: ZeptomailConfig): EmailProvider {
  return {
    async send(message: EmailMessage, idempotencyKey: string) {
      const response = await fetch(ZEPTOMAIL_EMAIL_URL, {
        method: 'POST',
        headers: {
          Authorization: `Zoho-enczapikey ${config.token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: { address: config.fromAddress, name: config.fromName },
          to: [{ email_address: { address: message.to } }],
          subject: message.subject,
          textbody: message.text,
          mime_headers: { 'X-PaySplit-Message-Id': idempotencyKey },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        // The response body can echo the recipient, so only the status is reported.
        throw new Error(`ZeptoMail rejected the email with HTTP ${response.status}`);
      }
    },
  };
}
