import { createHmac } from 'node:crypto';
import { createPaystackPaymentProvider } from '../../src/adapters/paystack/paystack-payment-provider.js';
import {
  PaymentRejectedError,
  PaymentUnavailableError,
  type AccountHolder,
  type Bank,
  type CollectionAccountResult,
  type PaymentProvider,
  type TestPayInRequest,
  type TestPayInResult,
  type TransferRequest,
  type TransferResult,
} from '../../src/ports/payment-provider.js';

export const TEST_PAYSTACK_SECRET = 'sk_test_paysplit_integration';

type Scripted = CollectionAccountResult | 'rejected' | 'unavailable';

/**
 * How the next transfer request goes: answered with a state, refused, lost before reaching the
 * provider, or lost after the provider created it (a timeout on the way back).
 */
export type TransferScript =
  TransferResult['state'] | 'rejected' | 'unavailable' | 'unavailable_after_create';

/**
 * Scripts the provider's answer to opening an account; webhooks go through the real Paystack
 * adapter, so tests sign them exactly as Paystack does.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'paystack';
  readonly opened: AccountHolder[] = [];
  openResult: Scripted = activeAccount();
  private readonly paystack = createPaystackPaymentProvider({
    baseUrl: 'https://api.paystack.co',
    secretKey: TEST_PAYSTACK_SECRET,
    preferredBank: 'test-bank',
  });

  openCollectionAccount(holder: AccountHolder): Promise<CollectionAccountResult> {
    this.opened.push(holder);
    if (this.openResult === 'rejected') {
      return Promise.reject(new PaymentRejectedError('Customer needs to be validated'));
    }
    if (this.openResult === 'unavailable') {
      return Promise.reject(new PaymentUnavailableError('fake outage'));
    }
    return Promise.resolve(this.openResult);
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
    TestPayInResult['state'] | 'rejected' | 'unavailable' | 'unavailable_after_create' =
    'successful';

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
    const state = script === 'unavailable_after_create' ? 'successful' : script;
    const created = {
      request,
      reference: request.reference,
      state,
      failureReason: state === 'failed' ? 'Declined' : null,
    };
    this.testPayIns.set(request.reference, created);
    if (script === 'unavailable_after_create') {
      return Promise.reject(new PaymentUnavailableError('timeout after create'));
    }
    return Promise.resolve(created);
  }

  verifyTestPayIn(reference: string): Promise<TestPayInResult | null> {
    return Promise.resolve(this.testPayIns.get(reference) ?? null);
  }

  verifyWebhook: PaymentProvider['verifyWebhook'] = (rawBody, headers) =>
    this.paystack.verifyWebhook(rawBody, headers);

  toPaymentEvent: PaymentProvider['toPaymentEvent'] = (webhook) =>
    this.paystack.toPaymentEvent(webhook);

  reset(): void {
    this.openResult = activeAccount();
    this.opened.length = 0;
    this.bankLookupsDown = false;
    this.lookups.length = 0;
    this.transfers.clear();
    this.transferRequests.length = 0;
    this.transferScript = 'pending';
    this.transfersDown = false;
    this.testMode = true;
    this.testPayIns.clear();
    this.testPayInRequests.length = 0;
    this.testPayInScript = 'successful';
  }
}

export const CUSTOMER_CODE = 'CUS_test_ada';

export function activeAccount(accountNumber = '9930000737'): CollectionAccountResult {
  return {
    status: 'active',
    customerReference: CUSTOMER_CODE,
    account: {
      providerAccountId: '253',
      accountNumber,
      accountName: 'PAYSPLIT/ADA OKAFOR',
      bankName: 'Test Bank',
      currency: 'NGN',
    },
  };
}

/** The legacy x-paystack-signature header for a body. */
export function paystackSignature(body: string): string {
  return createHmac('sha512', TEST_PAYSTACK_SECRET).update(body).digest('hex');
}
