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

/** A payout from PaySplit's balance at the provider to a bank account. */
export interface TransferRequest {
  /** Our unique id for the transfer: repeating it never pays twice. */
  reference: string;
  amountMinor: bigint;
  currency: string;
  recipient: { name: string; bankCode: string; accountNumber: string };
  /** Shown to the recipient. */
  reason: string;
}

/** The provider's view of a transfer. `pending` means the outcome is not known yet. */
export interface TransferResult {
  reference: string;
  state: 'pending' | 'successful' | 'failed' | 'reversed';
  providerTransferCode: string | null;
  /** What the provider charged for it, when it says. */
  feeMinor: bigint | null;
  /** For support: the provider's words on a failure. */
  failureReason: string | null;
}

/**
 * A test-mode pay-in (FR-32): the provider charges its own test instrument and pays the amount in
 * for the payer, then confirms it with a pay-in webhook like any other.
 */
export interface TestPayInRequest {
  /** Our unique id for the pay-in: repeating it never charges twice. */
  reference: string;
  amountMinor: bigint;
  currency: string;
  /** The collection account holder's email, which the provider knows them by. */
  payerEmail: string;
}

/** The provider's view of a test pay-in. Only the webhook confirms the money arrived. */
export interface TestPayInResult {
  reference: string;
  state: 'pending' | 'successful' | 'failed';
  /** For support: the provider's words on a failure. */
  failureReason: string | null;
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
      /** A bank transfer into a collection account, or a test pay-in we started. */
      origin: 'collection_account' | 'admin_test';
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
  | { type: 'transfer.updated'; transfer: TransferResult }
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
  /**
   * Starts a payout from our balance. Safe to call again with the same reference. Throws
   * PaymentUnavailableError when the outcome is unknown: verify before trying again.
   */
  initiateTransfer(request: TransferRequest): Promise<TransferResult>;
  /** The transfer with this reference, or null when the provider never received it. */
  verifyTransfer(reference: string): Promise<TransferResult | null>;
  /** True with sandbox credentials: only then can test pay-ins run. */
  readonly testMode: boolean;
  /**
   * Starts a test pay-in. Throws PaymentRejectedError outside test mode and
   * PaymentUnavailableError when the outcome is unknown: verify before trying again.
   */
  startTestPayIn(request: TestPayInRequest): Promise<TestPayInResult>;
  /** The test pay-in with this reference, or null when the provider never received it. */
  verifyTestPayIn(reference: string): Promise<TestPayInResult | null>;
  /** Throws InvalidWebhookSignatureError unless the raw body is signed by the provider. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): VerifiedWebhook;
  toPaymentEvent(webhook: Pick<VerifiedWebhook, 'eventType' | 'payload'>): PaymentEvent;
}

export class PaymentRejectedError extends Error {
  /** The provider's HTTP status, when it answered with one. */
  readonly httpStatus: number | undefined;
  /** The provider's own error code, such as "not_found", when it gave one. */
  readonly providerCode: string | undefined;

  constructor(
    message: string,
    options?: ErrorOptions & { httpStatus?: number; providerCode?: string | undefined },
  ) {
    super(message, options);
    this.name = 'PaymentRejectedError';
    this.httpStatus = options?.httpStatus;
    this.providerCode = options?.providerCode;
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
