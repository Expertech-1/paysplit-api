export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailProvider {
  /**
   * Sends one email. Providers that support it use the idempotency key so a retried send after
   * an uncertain failure delivers at most once; the others tag the email with it.
   */
  send(message: EmailMessage, idempotencyKey: string): Promise<void>;
}
