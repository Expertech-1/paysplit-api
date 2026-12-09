export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailProvider {
  /**
   * Sends one email. The idempotency key makes a retried send after an uncertain failure
   * deliver at most once.
   */
  send(message: EmailMessage, idempotencyKey: string): Promise<void>;
}
