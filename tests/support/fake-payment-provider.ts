import { createHmac } from 'node:crypto';
import { createPaystackPaymentProvider } from '../../src/adapters/paystack/paystack-payment-provider.js';
import {
  PaymentRejectedError,
  PaymentUnavailableError,
  type AccountHolder,
  type CollectionAccountResult,
  type PaymentProvider,
} from '../../src/ports/payment-provider.js';

export const TEST_PAYSTACK_SECRET = 'sk_test_paysplit_integration';

type Scripted = CollectionAccountResult | 'rejected' | 'unavailable';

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

  verifyWebhook: PaymentProvider['verifyWebhook'] = (rawBody, headers) =>
    this.paystack.verifyWebhook(rawBody, headers);

  toPaymentEvent: PaymentProvider['toPaymentEvent'] = (webhook) =>
    this.paystack.toPaymentEvent(webhook);

  reset(): void {
    this.openResult = activeAccount();
    this.opened.length = 0;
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
