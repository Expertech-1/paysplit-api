import { createHmac } from 'node:crypto';
import {
  createHepaidPaymentProvider,
  HEPAID_SIGNATURE_HEADER,
} from '../../src/adapters/hepaid/hepaid-payment-provider.js';
import {
  PaymentRejectedError,
  PaymentUnavailableError,
  type AccountHolder,
  type Bank,
  type CollectionAccountResult,
  type PayInEvent,
  type PaymentProvider,
  type TestPayInRequest,
  type TestPayInResult,
  type TransferRequest,
  type TransferResult,
} from '../../src/ports/payment-provider.js';

export const TEST_WEBHOOK_SECRET = 'whsec_paysplit_integration';

type Scripted = CollectionAccountResult | 'rejected' | 'unavailable';

/**
 * How the next transfer request goes: answered with a state, refused, lost before reaching the
 * provider, or lost after the provider created it (a timeout on the way back).
 */
export type TransferScript =
  TransferResult['state'] | 'rejected' | 'unavailable' | 'unavailable_after_create';

/**
 * Scripts the provider's answer to opening an account; webhooks go through the real HePaid
 * adapter, so tests sign them exactly as HePaid does.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'hepaid';
  readonly opened: AccountHolder[] = [];
  openResult: Scripted = activeAccount();
  /** Accounts the provider holds, by our opening reference. */
  readonly collectionAccounts = new Map<string, CollectionAccountResult>();
  private readonly hepaid = createHepaidPaymentProvider({
    baseUrl: 'https://hepaid.invalid',
    secretKey: 'hp_test_sk_paysplit_integration',
    webhookSecret: TEST_WEBHOOK_SECRET,
  });

  openCollectionAccount(holder: AccountHolder): Promise<CollectionAccountResult> {
    this.opened.push(holder);
    const existing = this.collectionAccounts.get(holder.reference);
    if (existing) return Promise.resolve(existing);
    if (this.openResult === 'rejected') {
      return Promise.reject(new PaymentRejectedError('Customer BVN could not be validated'));
    }
    if (this.openResult === 'unavailable') {
      return Promise.reject(new PaymentUnavailableError('fake outage'));
    }
    this.collectionAccounts.set(holder.reference, this.openResult);
    return Promise.resolve(this.openResult);
  }

  findCollectionAccount(reference: string): Promise<CollectionAccountResult | null> {
    return Promise.resolve(this.collectionAccounts.get(reference) ?? null);
  }

  /** Confirmed credits into each account, newest first, by our opening reference. */
  readonly credits = new Map<string, PayInEvent[]>();
  creditsDown = false;

  listCollectionAccountPayIns(reference: string): Promise<PayInEvent[]> {
    if (this.creditsDown) return Promise.reject(new PaymentUnavailableError('fake outage'));
    return Promise.resolve([...(this.credits.get(reference) ?? [])]);
  }

  /** A bank transfer into the account, as the gateway confirms it. */
  credit(reference: string, payIn: Omit<PayInEvent, 'type' | 'origin' | 'customerReference'>) {
    const credit: PayInEvent = {
      type: 'pay_in.succeeded',
      origin: 'collection_account',
      customerReference: reference,
      ...payIn,
    };
    this.credits.set(reference, [credit, ...(this.credits.get(reference) ?? [])]);
    return credit;
  }

  /** Bank code → account number → holder name. */
  accounts = new Map<string, Map<string, string>>([
    ['057', new Map([['0000000000', 'ZENITH TEST ACCOUNT']])],
    ['058', new Map([['0123456789', 'MAMA ADA OKAFOR']])],
  ]);
  bankLookupsDown = false;
  readonly lookups: { bankCode: string; accountNumber: string }[] = [];

  listBanks(): Promise<Bank[]> {
    if (this.bankLookupsDown) return Promise.reject(new PaymentUnavailableError('fake outage'));
    return Promise.resolve([
      { code: '058', name: 'Guaranty Trust Bank' },
      { code: '057', name: 'Zenith Bank' },
    ]);
  }

  resolveAccount(bankCode: string, accountNumber: string) {
    this.lookups.push({ bankCode, accountNumber });
    if (this.bankLookupsDown) return Promise.reject(new PaymentUnavailableError('fake outage'));
    const accountName = this.accounts.get(bankCode)?.get(accountNumber);
    return Promise.resolve(accountName ? { accountName } : null);
  }

  /** Transfers the provider holds, by reference. */
  readonly transfers = new Map<string, TransferResult & { request: TransferRequest }>();
  readonly transferRequests: TransferRequest[] = [];
  transferScript: TransferScript = 'pending';
  transfersDown = false;

  initiateTransfer(request: TransferRequest): Promise<TransferResult> {
    this.transferRequests.push(request);
    const existing = this.transfers.get(request.reference);
    if (existing) return Promise.resolve(existing);
    const script = this.transferScript;
    if (script === 'rejected') {
      return Promise.reject(new PaymentRejectedError('Insufficient balance', { httpStatus: 400 }));
    }
    if (script === 'unavailable') return Promise.reject(new PaymentUnavailableError('timeout'));
    const state = script === 'unavailable_after_create' ? 'pending' : script;
    const created = this.recordTransfer(request, state);
    if (script === 'unavailable_after_create') {
      return Promise.reject(new PaymentUnavailableError('timeout after create'));
    }
    return Promise.resolve(created);
  }

  verifyTransfer(reference: string): Promise<TransferResult | null> {
    if (this.transfersDown) return Promise.reject(new PaymentUnavailableError('fake outage'));
    return Promise.resolve(this.transfers.get(reference) ?? null);
  }

  /** Moves a transfer the provider holds to a new state, as the bank would. */
  settleTransfer(
    reference: string,
    state: TransferResult['state'],
    feeMinor: bigint | null = 1000n,
  ) {
    const transfer = this.transfers.get(reference);
    if (!transfer) throw new Error(`No transfer ${reference}`);
    Object.assign(transfer, {
      state,
      feeMinor,
      failureReason: state === 'successful' || state === 'pending' ? null : 'Account closed',
    });
    return transfer;
  }

  private recordTransfer(request: TransferRequest, state: TransferResult['state']) {
    const created = {
      request,
      reference: request.reference,
      state,
      providerTransferCode: `TRF_${String(this.transfers.size + 1)}`,
      feeMinor: state === 'successful' ? 1000n : null,
      failureReason: state === 'failed' ? 'Account closed' : null,
    };
    this.transfers.set(request.reference, created);
    return created;
  }

  testMode = true;
  /** Test pay-ins the provider holds, by reference. */
  readonly testPayIns = new Map<string, TestPayInResult & { request: TestPayInRequest }>();
  readonly testPayInRequests: TestPayInRequest[] = [];
  /** How the next test pay-in request goes, as for transfers. */
  testPayInScript:
    TestPayInResult['state'] | 'rejected' | 'unavailable' | 'unavailable_after_create' = 'pending';

  startTestPayIn(request: TestPayInRequest): Promise<TestPayInResult> {
    this.testPayInRequests.push(request);
    if (!this.testMode) return Promise.reject(new PaymentRejectedError('Needs test keys'));
    const existing = this.testPayIns.get(request.reference);
    if (existing) {
      return Promise.reject(new PaymentRejectedError('Duplicate Transaction Reference'));
    }
    const script = this.testPayInScript;
    if (script === 'rejected') return Promise.reject(new PaymentRejectedError('Invalid amount'));
    if (script === 'unavailable') return Promise.reject(new PaymentUnavailableError('timeout'));
    const state = script === 'unavailable_after_create' ? 'pending' : script;
    const created = {
      request,
      reference: request.reference,
      state,
      payIn: state === 'successful' ? testPayIn(request) : null,
      checkoutUrl: state === 'pending' ? checkoutUrl(request.reference) : null,
      failureReason: state === 'failed' ? 'Declined' : null,
    };
    this.testPayIns.set(request.reference, created);
    if (script === 'unavailable_after_create') {
      return Promise.reject(new PaymentUnavailableError('timeout after create'));
    }
    return Promise.resolve(created);
  }

  /** The admin pays the sandbox checkout. */
  payTestPayIn(reference: string) {
    const payIn = this.testPayIns.get(reference);
    if (!payIn) throw new Error(`No test pay-in ${reference}`);
    Object.assign(payIn, {
      state: 'successful',
      payIn: testPayIn(payIn.request),
      checkoutUrl: null,
    });
  }

  verifyTestPayIn(reference: string): Promise<TestPayInResult | null> {
    return Promise.resolve(this.testPayIns.get(reference) ?? null);
  }

  verifyWebhook: PaymentProvider['verifyWebhook'] = (rawBody, headers) =>
    this.hepaid.verifyWebhook(rawBody, headers);

  toPaymentEvent: PaymentProvider['toPaymentEvent'] = (webhook) =>
    this.hepaid.toPaymentEvent(webhook);

  reset(): void {
    this.openResult = activeAccount();
    this.opened.length = 0;
    this.collectionAccounts.clear();
    this.credits.clear();
    this.creditsDown = false;
    this.bankLookupsDown = false;
    this.lookups.length = 0;
    this.transfers.clear();
    this.transferRequests.length = 0;
    this.transferScript = 'pending';
    this.transfersDown = false;
    this.testMode = true;
    this.testPayIns.clear();
    this.testPayInRequests.length = 0;
    this.testPayInScript = 'pending';
  }
}

export function activeAccount(accountNumber = '9930000737'): CollectionAccountResult {
  return {
    status: 'active',
    account: {
      providerAccountId: '0192e0a1-0b6c-7a10-8000-0a1b2c3d4e20',
      accountNumber,
      accountName: 'Ada Okafor',
      bankName: 'Wema bank',
      currency: 'NGN',
    },
  };
}

function testPayIn(request: TestPayInRequest): PayInEvent {
  return {
    type: 'pay_in.succeeded',
    origin: 'admin_test',
    customerReference: request.reference,
    reference: request.reference,
    amountMinor: request.amountMinor,
    feeMinor: 0n,
    currency: request.currency,
    paidAt: new Date(),
    senderName: null,
    senderBank: null,
    narration: null,
  };
}

export function checkoutUrl(reference: string): string {
  return `https://checkout.hepaid.invalid/pay/${reference}`;
}

/** The HePaid-Signature header for a body, signed now. */
export function hepaidSignature(body: string, at = new Date()): string {
  const timestamp = Math.floor(at.getTime() / 1000);
  const signature = createHmac('sha256', TEST_WEBHOOK_SECRET)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

export { HEPAID_SIGNATURE_HEADER };
