import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHepaidPaymentProvider,
  toPaymentEvent,
} from '../../src/adapters/hepaid/hepaid-payment-provider.js';
import {
  InvalidWebhookSignatureError,
  PaymentRejectedError,
  PaymentUnavailableError,
} from '../../src/ports/payment-provider.js';

const fixtureText = (name: string): string =>
  readFileSync(new URL(`../fixtures/hepaid/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string): unknown => JSON.parse(fixtureText(name));

const SECRET_KEY = 'hp_test_sk_unit';
const WEBHOOK_SECRET = 'whsec_unit';
const NOW = new Date('2026-12-12T10:00:00Z');
const BASE_URL = 'https://hepaid.example';

const provider = createHepaidPaymentProvider({
  baseUrl: BASE_URL,
  secretKey: SECRET_KEY,
  webhookSecret: WEBHOOK_SECRET,
  now: () => NOW,
});

const holder = {
  reference: 'paysplit_sa_5f0f2b9e-0c83-4d55-9b8f-8b1d0c6f6a10',
  userId: '5f0f2b9e-0c83-4d55-9b8f-8b1d0c6f6a11',
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Okafor',
  identity: { type: 'bvn' as const, number: '54651333604' },
};

/** Answers fetch calls in order with [status, body] pairs. */
function respondInOrder(...answers: [number, unknown][]) {
  const fetchMock = vi.fn();
  for (const [status, body] of answers) {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function call(fetchMock: ReturnType<typeof vi.fn>, index = 0) {
  const [url, init] = fetchMock.mock.calls[index] as [URL, RequestInit];
  const headers = init.headers as Record<string, string>;
  return {
    url: url.toString(),
    method: init.method,
    auth: headers.Authorization,
    idempotencyKey: headers['Idempotency-Key'],
    body: init.body ? (JSON.parse(init.body as string) as unknown) : undefined,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('HePaid collection accounts', () => {
  it('reserves a virtual account with the identity number, keyed by our reference', async () => {
    const fetchMock = respondInOrder([200, fixture('virtual-account-active')]);

    const result = await provider.openCollectionAccount(holder);

    // The Wema number is shown: the sandbox's bank simulator pays into it.
    expect(result).toEqual({
      status: 'active',
      account: {
        providerAccountId: '0192e0a1-0b6c-7a10-8000-0a1b2c3d4e20',
        accountNumber: '9930000737',
        accountName: 'Ada Okafor',
        bankName: 'Wema bank',
        currency: 'NGN',
      },
    });
    expect(call(fetchMock)).toEqual({
      url: `${BASE_URL}/v1/virtual-accounts`,
      method: 'POST',
      auth: `Bearer ${SECRET_KEY}`,
      idempotencyKey: holder.reference,
      body: {
        reference: holder.reference,
        customer: { email: 'ada@example.com', name: 'Ada Okafor', externalId: holder.userId },
        accountName: 'Ada Okafor',
        currency: 'NGN',
        identity: { type: 'Bvn', number: '54651333604' },
      },
    });
  });

  it('reports an account still being reserved, or one the gateway failed', async () => {
    respondInOrder(
      [200, fixture('virtual-account-pending')],
      [200, fixture('virtual-account-failed')],
    );

    await expect(provider.findCollectionAccount(holder.reference)).resolves.toEqual({
      status: 'pending',
    });
    await expect(provider.findCollectionAccount(holder.reference)).resolves.toEqual({
      status: 'failed',
      reason:
        'You cannot reserve more than 1 account(s) for a customer. Please contact support for assistance.',
    });
  });

  it('looks an opening up by reference, and answers null when HePaid has none', async () => {
    const fetchMock = respondInOrder([404, fixture('error-not-found')]);

    await expect(provider.findCollectionAccount(holder.reference)).resolves.toBeNull();
    expect(call(fetchMock)).toMatchObject({
      url: `${BASE_URL}/v1/virtual-accounts/${holder.reference}`,
      method: 'GET',
      idempotencyKey: undefined,
    });
  });

  it('treats a refusal as final and an outage, bad key or request in flight as temporary', async () => {
    respondInOrder(
      [422, fixture('error-identity-required')],
      [401, fixture('error-unauthorized')],
      [409, fixture('error-idempotency-in-progress')],
      [502, { success: false, data: null, error: { code: 'gateway_unavailable' } }],
    );

    const refused = provider.openCollectionAccount(holder);
    await expect(refused).rejects.toBeInstanceOf(PaymentRejectedError);
    await expect(refused).rejects.toMatchObject({
      httpStatus: 422,
      providerCode: 'identity_required',
    });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(provider.openCollectionAccount(holder)).rejects.toBeInstanceOf(
        PaymentUnavailableError,
      );
    }
  });

  it('treats a network failure as temporary, without echoing the request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    const failure = provider.resolveAccount('058', '0123456789');
    await expect(failure).rejects.toBeInstanceOf(PaymentUnavailableError);
    await expect(failure).rejects.toThrow('HePaid GET /banks/resolve failed');
  });
});

describe('HePaid banks', () => {
  it('lists each bank once, by name', async () => {
    const fetchMock = respondInOrder([200, fixture('banks')]);

    await expect(provider.listBanks()).resolves.toEqual([
      { code: '044', name: 'Access Bank' },
      { code: '058', name: 'GTBank' },
    ]);
    expect(call(fetchMock).url).toBe(`${BASE_URL}/v1/banks?currency=NGN`);
  });

  it('resolves an account name, and answers null for no such account', async () => {
    const fetchMock = respondInOrder(
      [200, fixture('resolve-account')],
      [422, fixture('error-invalid-recipient')],
    );

    await expect(provider.resolveAccount('058', '0123456789')).resolves.toEqual({
      accountName: 'MAMA ADA OKAFOR',
    });
    await expect(provider.resolveAccount('058', '0000000000')).resolves.toBeNull();
    expect(call(fetchMock).url).toBe(
      `${BASE_URL}/v1/banks/resolve?currency=NGN&bankCode=058&accountNumber=0123456789`,
    );
  });
});

describe('HePaid transfers', () => {
  const transferRequest = {
    reference: '5f0f2b9e-0c83-4d55-9b8f-8b1d0c6f6a10',
    amountMinor: 5_000_000n,
    currency: 'NGN',
    recipient: { name: 'MAMA ADA OKAFOR', bankCode: '058', accountNumber: '0123456789' },
    reason: 'PaySplit: Monthly upkeep',
  };

  it('sends a payout with our reference as its idempotency key', async () => {
    const fetchMock = respondInOrder([200, fixture('transfer-pending')]);

    await expect(provider.initiateTransfer(transferRequest)).resolves.toEqual({
      reference: '00000000-0000-4000-8000-000000000000',
      state: 'pending',
      providerTransferCode: '01a26b04-3333-7b10-8000-0a1b2c3d4e08',
      feeMinor: 1000n,
      failureReason: null,
    });
    expect(call(fetchMock)).toMatchObject({
      url: `${BASE_URL}/v1/transfers`,
      method: 'POST',
      idempotencyKey: transferRequest.reference,
      body: {
        reference: transferRequest.reference,
        narration: 'PaySplit: Monthly upkeep',
        amount: 5_000_000,
        currency: 'NGN',
        recipient: { bankCode: '058', accountNumber: '0123456789', accountName: 'MAMA ADA OKAFOR' },
      },
    });
  });

  it('refuses for good on insufficient balance', async () => {
    respondInOrder([422, fixture('error-insufficient-balance')]);
    await expect(provider.initiateTransfer(transferRequest)).rejects.toMatchObject({
      name: 'PaymentRejectedError',
      providerCode: 'insufficient_balance',
    });
  });

  it('verifies a transfer by reference, and answers null when HePaid never got it', async () => {
    const fetchMock = respondInOrder(
      [
        200,
        {
          success: true,
          data: (fixture('transfer-failed') as { data: unknown }).data,
          error: null,
        },
      ],
      [404, fixture('error-not-found')],
    );

    await expect(provider.verifyTransfer(transferRequest.reference)).resolves.toMatchObject({
      state: 'failed',
      failureReason: 'Account is dormant',
      feeMinor: 2500n,
    });
    await expect(provider.verifyTransfer(transferRequest.reference)).resolves.toBeNull();
    expect(call(fetchMock).url).toBe(`${BASE_URL}/v1/transfers/${transferRequest.reference}`);
  });
});

describe('HePaid test pay-ins', () => {
  const payIn = {
    reference: '5f0f2b9e-0c83-4d55-9b8f-8b1d0c6f6a12',
    amountMinor: 2_500_000n,
    currency: 'NGN',
    payer: { email: 'ada@example.com', name: 'Ada Okafor' },
    returnUrl: 'https://paysplit.example/admin/pay-ins/5f0f2b9e-0c83-4d55-9b8f-8b1d0c6f6a12',
  };

  it('creates a card checkout marked as a PaySplit test pay-in', async () => {
    const fetchMock = respondInOrder([200, fixture('transaction-pending')]);

    await expect(provider.startTestPayIn(payIn)).resolves.toEqual({
      reference: '00000000-0000-4000-8000-000000000000',
      state: 'pending',
      payIn: null,
      checkoutUrl: 'https://hepaid-checkout-dev-14573850302.europe-west1.run.app/pay/tok_test',
      failureReason: null,
    });
    expect(call(fetchMock)).toMatchObject({
      url: `${BASE_URL}/v1/transactions`,
      idempotencyKey: payIn.reference,
      body: {
        reference: payIn.reference,
        amount: 2_500_000,
        currency: 'NGN',
        customer: payIn.payer,
        callbackUrl: payIn.returnUrl,
        metadata: { paysplit_pay_in: 'admin_test' },
        channels: ['Card'],
      },
    });
  });

  it('runs only with a test key', async () => {
    const live = createHepaidPaymentProvider({ baseUrl: BASE_URL, secretKey: 'hp_live_sk_x' });
    expect(live.testMode).toBe(false);
    await expect(live.startTestPayIn(payIn)).rejects.toBeInstanceOf(PaymentRejectedError);
  });

  it('verifies with a fresh idempotency key each time', async () => {
    const fetchMock = respondInOrder(
      [200, fixture('transaction-pending')],
      [200, fixture('transaction-pending')],
    );
    await provider.verifyTestPayIn(payIn.reference);
    await provider.verifyTestPayIn(payIn.reference);

    expect(call(fetchMock, 0).url).toBe(`${BASE_URL}/v1/transactions/${payIn.reference}/verify`);
    expect(call(fetchMock, 0).idempotencyKey).not.toBe(call(fetchMock, 1).idempotencyKey);
  });
});

describe('HePaid polling without webhooks', () => {
  it("reads an account's confirmed credits as pay-ins, skipping unconfirmed ones", async () => {
    const fetchMock = respondInOrder([200, fixture('virtual-account-credits')]);

    await expect(provider.listCollectionAccountPayIns(holder.reference)).resolves.toEqual([
      {
        type: 'pay_in.succeeded',
        origin: 'collection_account',
        customerReference: holder.reference,
        reference: '01a26b01-7c3e-7b10-8000-0a1b2c3d4e05',
        amountMinor: 50_000_000n,
        feeMinor: 30_000n,
        currency: 'NGN',
        paidAt: new Date('2026-12-11T12:15:46Z'),
        senderName: 'ACME PAYROLL LTD',
        senderBank: '058',
        narration: 'December salary',
      },
    ]);
    expect(call(fetchMock)).toMatchObject({
      method: 'GET',
      url: `${BASE_URL}/v1/virtual-accounts/${holder.reference}/transactions?page=1&pageSize=20`,
    });
  });

  it('answers no pay-ins for an account HePaid does not know', async () => {
    respondInOrder([404, fixture('error-not-found')]);
    await expect(provider.listCollectionAccountPayIns(holder.reference)).resolves.toEqual([]);
  });

  it('returns a paid test pay-in as the pay-in to record, by our reference', async () => {
    respondInOrder([200, fixture('transaction-succeeded')]);

    await expect(provider.verifyTestPayIn('00000000-0000-4000-8000-000000000000')).resolves.toEqual(
      {
        reference: '00000000-0000-4000-8000-000000000000',
        state: 'successful',
        checkoutUrl: null,
        failureReason: null,
        payIn: expect.objectContaining({
          origin: 'admin_test',
          customerReference: '00000000-0000-4000-8000-000000000000',
          reference: '00000000-0000-4000-8000-000000000000',
          amountMinor: 2_500_000n,
          feeMinor: 37_500n,
          paidAt: new Date('2026-12-12T10:00:05Z'),
        }),
      },
    );
  });
});

describe('HePaid webhooks', () => {
  const body = fixtureText('virtual-account-credited');
  const sign = (raw: string, at = NOW, secret = WEBHOOK_SECRET) => {
    const timestamp = Math.floor(at.getTime() / 1000);
    const hex = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex');
    return `t=${timestamp},v1=${hex}`;
  };

  it('accepts a body signed with the endpoint secret and keys it by the event id', () => {
    expect(
      provider.verifyWebhook(Buffer.from(body), { 'hepaid-signature': sign(body) }),
    ).toMatchObject({
      eventKey: 'evt_01a26b01-0000-7000-8000-000000000001',
      eventType: 'virtual_account.credited',
    });
  });

  it.each([
    ['no signature', undefined],
    ['another secret', sign(body, NOW, 'whsec_other')],
    ['a changed body', sign(`${body} `)],
    ['an old timestamp', sign(body, new Date(NOW.getTime() - 6 * 60 * 1000))],
  ])('rejects %s', (_case, header) => {
    expect(() => provider.verifyWebhook(Buffer.from(body), { 'hepaid-signature': header })).toThrow(
      InvalidWebhookSignatureError,
    );
  });

  it('rejects every webhook when no secret is configured', () => {
    const unsigned = createHepaidPaymentProvider({ baseUrl: BASE_URL, secretKey: SECRET_KEY });
    expect(() =>
      unsigned.verifyWebhook(Buffer.from(body), { 'hepaid-signature': sign(body) }),
    ).toThrow(InvalidWebhookSignatureError);
  });

  it('maps a virtual account credit to a pay-in into that account, with the fee PaySplit bears', () => {
    const { type, data } = fixture('virtual-account-credited') as {
      type: string;
      data: Record<string, unknown>;
    };
    expect(toPaymentEvent(type, data)).toEqual({
      type: 'pay_in.succeeded',
      origin: 'collection_account',
      customerReference: 'paysplit_sa_00000000-0000-4000-8000-000000000000',
      reference: '01a26b01-7c3e-7b10-8000-0a1b2c3d4e05',
      amountMinor: 50_000_000n,
      feeMinor: 30_000n,
      currency: 'NGN',
      paidAt: new Date('2026-12-11T12:15:46Z'),
      senderName: 'ACME PAYROLL LTD',
      senderBank: '058',
      narration: 'December salary',
    });
  });

  it('maps only payments marked as PaySplit test pay-ins, by our reference', () => {
    const ours = fixture('payment-succeeded-test-pay-in') as {
      data: Record<string, unknown>;
    };
    const other = fixture('payment-succeeded-other') as { data: Record<string, unknown> };

    expect(toPaymentEvent('payment.succeeded', ours.data)).toMatchObject({
      type: 'pay_in.succeeded',
      origin: 'admin_test',
      customerReference: '00000000-0000-4000-8000-000000000000',
      reference: '00000000-0000-4000-8000-000000000000',
      feeMinor: 37_500n,
    });
    expect(toPaymentEvent('payment.succeeded', other.data)).toEqual({
      type: 'ignored',
      reason: 'payment not started by a PaySplit test pay-in',
    });
    expect(
      toPaymentEvent('payment.succeeded', { ...ours.data, feeBearer: 'Customer' }),
    ).toMatchObject({ feeMinor: 0n });
  });

  it('maps transfer outcomes and ignores everything else', () => {
    const reversed = fixture('transfer-reversed') as { data: Record<string, unknown> };
    expect(toPaymentEvent('transfer.reversed', reversed.data)).toEqual({
      type: 'transfer.updated',
      transfer: {
        reference: '00000000-0000-4000-8000-000000000000',
        state: 'reversed',
        providerTransferCode: '01a26b04-3333-7b10-8000-0a1b2c3d4e08',
        feeMinor: 2500n,
        failureReason: 'Beneficiary bank returned the funds',
      },
    });
    expect(toPaymentEvent('wallet.credited', {})).toEqual({
      type: 'ignored',
      reason: 'event wallet.credited',
    });
  });

  it("ignores other products' payments whose metadata PaySplit could not read", () => {
    expect(
      toPaymentEvent('payment.succeeded', { metadata: { orderId: 42 }, amount: 'odd' }),
    ).toMatchObject({ type: 'ignored' });
  });

  it('reads a transfer status HePaid adds later as still pending', () => {
    const reversed = fixture('transfer-reversed') as { data: Record<string, unknown> };
    expect(
      toPaymentEvent('transfer.reversed', { ...reversed.data, status: 'Queued' }),
    ).toMatchObject({ transfer: { state: 'pending', failureReason: null } });
  });

  it('throws on a known event it cannot read, so the job retries and alerts', () => {
    expect(() => toPaymentEvent('virtual_account.credited', { transaction: {} })).toThrow();
  });
});
