/** Who a collection (virtual) account is opened for. Phone is E.164. */
export interface AccountHolder {
  email: string;
  firstName: string;
  lastName: string;
  phoneNumber: string;
}

/** A bank account number that receives money for one PaySplit user. */
export interface CollectionAccount {
  providerAccountId: string;
  accountNumber: string;
  accountName: string;
  bankName: string;
  currency: string;
}

/**
 * The provider's answer to opening a collection account. `pending` means the provider assigns
 * the account later and says so through a webhook.
 */
export type CollectionAccountResult =
  | { status: 'active'; customerReference: string; account: CollectionAccount }
  | { status: 'pending'; customerReference: string };

/** A bank users can pay into, by the provider's bank code. */
export interface Bank {
  code: string;
  name: string;
}

/** A webhook whose signature checked out, before it is understood. */
export interface VerifiedWebhook {
  /** Unique per event at the provider: the same delivery retried has the same key. */
  eventKey: string;
  eventType: string;
  payload: Record<string, unknown>;
}

/** What a webhook means to PaySplit. Events PaySplit does not act on are `ignored`. */
export type PaymentEvent =
  | { type: 'collection_account.assigned'; customerReference: string; account: CollectionAccount }
  | { type: 'collection_account.failed'; customerReference: string; reason: string }
  | {
      type: 'pay_in.succeeded';
      customerReference: string;
      /** The provider's unique reference for the payment. */
      reference: string;
      amountMinor: bigint;
      /** What the provider kept from the amount, in the same currency. */
      feeMinor: bigint;
      currency: string;
      paidAt: Date;
      senderName: string | null;
      senderBank: string | null;
      narration: string | null;
    }
  | { type: 'ignored'; reason: string };

/**
 * Payments for one region (Paystack for Nigeria). Adapters throw PaymentRejectedError when the
 * provider refuses a request for good (retrying cannot help) and PaymentUnavailableError when
 * there is no answer (outage, timeout, bad credentials), which is safe to retry.
 */
export interface PaymentProvider {
  readonly name: string;
  /** Idempotent: returns the holder's existing account when the provider already has one. */
  openCollectionAccount(holder: AccountHolder): Promise<CollectionAccountResult>;
  /** Banks that accept transfers to account numbers, sorted by name. */
  listBanks(): Promise<Bank[]>;
  /** The account holder's name, or null when the bank has no such account. */
  resolveAccount(bankCode: string, accountNumber: string): Promise<{ accountName: string } | null>;
  /** Throws InvalidWebhookSignatureError unless the raw body is signed by the provider. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): VerifiedWebhook;
  toPaymentEvent(webhook: Pick<VerifiedWebhook, 'eventType' | 'payload'>): PaymentEvent;
}

export class PaymentRejectedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PaymentRejectedError';
  }
}

export class PaymentUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PaymentUnavailableError';
  }
}

export class InvalidWebhookSignatureError extends Error {
  constructor(message = 'Webhook signature is missing or invalid') {
    super(message);
    this.name = 'InvalidWebhookSignatureError';
  }
}
