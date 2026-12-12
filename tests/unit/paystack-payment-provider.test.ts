import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPaystackPaymentProvider,
  toPaymentEvent,
} from '../../src/adapters/paystack/paystack-payment-provider.js';
import {
  InvalidWebhookSignatureError,
  PaymentRejectedError,
  PaymentUnavailableError,
} from '../../src/ports/payment-provider.js';

const fixtureText = (name: string): string =>
  readFileSync(new URL(`../fixtures/paystack/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string): unknown => JSON.parse(fixtureText(name));

const SECRET_KEY = 'sk_test_unit';
const SIGNING_SECRET = 'whsec_unit';
const NOW = new Date('2026-12-11T12:00:00Z');

const config = {
  baseUrl: 'https://api.paystack.co',
  secretKey: SECRET_KEY,
  preferredBank: 'test-bank',
  now: () => NOW,
};
const provider = createPaystackPaymentProvider(config);
const signedProvider = createPaystackPaymentProvider({
  ...config,
  webhookSigningSecret: SIGNING_SECRET,
});

const holder = {
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Okafor',
  phoneNumber: '+2348031234567',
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

function call(fetchMock: ReturnType<typeof vi.fn>, index: number) {
  const [url, init] = fetchMock.mock.calls[index] as [URL, RequestInit];
  return {
    url: url.toString(),
    method: init.method,
    auth: (init.headers as Record<string, string>).Authorization,
    body: init.body ? (JSON.parse(init.body as string) as unknown) : undefined,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Paystack collection accounts', () => {
  it('creates the customer, then a dedicated account on the configured bank', async () => {
    const fetchMock = respondInOrder(
      [200, fixture('customer-created')],
      [200, fixture('dedicated-accounts-empty')],
      [200, fixture('dedicated-account-created')],
    );

    const result = await provider.openCollectionAccount(holder);

    expect(result).toEqual({
      status: 'active',
      customerReference: 'CUS_xnxdt6s1zg1f4nx',
      account: {
        providerAccountId: '253',
        accountNumber: '9930000737',
        accountName: 'PAYSPLIT/ADA OKAFOR',
        bankName: 'Test Bank',
        currency: 'NGN',
      },
    });
    expect(call(fetchMock, 0)).toEqual({
      url: 'https://api.paystack.co/customer',
      method: 'POST',
      auth: `Bearer ${SECRET_KEY}`,
      body: {
        email: 'ada@example.com',
        first_name: 'Ada',
        last_name: 'Okafor',
        phone: '+2348031234567',
      },
    });
    expect(call(fetchMock, 1).url).toBe(
      'https://api.paystack.co/dedicated_account?active=true&customer=1173',
    );
    expect(call(fetchMock, 2)).toMatchObject({
      url: 'https://api.paystack.co/dedicated_account',
      body: { customer: 'CUS_xnxdt6s1zg1f4nx', preferred_bank: 'test-bank' },
    });
  });

  it('returns the existing account instead of opening a second one', async () => {
    const fetchMock = respondInOrder(
      [200, fixture('customer-created')],
      [200, fixture('dedicated-accounts-one')],
    );

    const result = await provider.openCollectionAccount(holder);

    expect(result).toMatchObject({ status: 'active', account: { accountNumber: '9930000737' } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports pending when the provider assigns the account later', async () => {
    respondInOrder(
      [200, fixture('customer-created')],
      [200, fixture('dedicated-accounts-empty')],
      [200, { status: true, message: 'Assign dedicated account in progress' }],
    );

    await expect(provider.openCollectionAccount(holder)).resolves.toEqual({
      status: 'pending',
      customerReference: 'CUS_xnxdt6s1zg1f4nx',
    });
  });

  it('treats a 400 as a refusal that retrying cannot fix', async () => {
    respondInOrder(
      [200, fixture('customer-created')],
      [200, fixture('dedicated-accounts-empty')],
      [400, fixture('customer-validation-required')],
    );

    const error = await provider.openCollectionAccount(holder).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaymentRejectedError);
    expect((error as Error).message).toMatch(/validated/);
  });

  it("treats a feature the business lacks (403) as a refusal, keeping Paystack's reason", async () => {
    respondInOrder(
      [200, fixture('customer-created')],
      [403, { status: false, message: 'Dedicated NUBAN is not available for your business' }],
    );

    const error = await provider.openCollectionAccount(holder).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaymentRejectedError);
    expect((error as Error).message).toBe('Dedicated NUBAN is not available for your business');
  });

  it.each([
    ['a bad key', 401, fixture('invalid-key')],
    ['an outage', 503, { status: false, message: 'Service unavailable' }],
    ['an unreadable body', 200, '<html>'],
  ])('treats %s as unavailable, so the job retries', async (_name, status, body) => {
    respondInOrder([status, body]);
    await expect(provider.openCollectionAccount(holder)).rejects.toBeInstanceOf(
      PaymentUnavailableError,
    );
  });

  it('treats a network failure as unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(provider.openCollectionAccount(holder)).rejects.toBeInstanceOf(
      PaymentUnavailableError,
    );
  });
});

describe('Paystack banks', () => {
  it('walks every page and keeps active transfer banks once, sorted by name', async () => {
    const fetchMock = respondInOrder(
      [200, fixture('banks-page-1')],
      [200, fixture('banks-page-2')],
    );

    expect(await provider.listBanks()).toEqual([
      { code: '044', name: 'Access Bank' },
      { code: '058', name: 'Guaranty Trust Bank' },
      { code: '057', name: 'Zenith Bank' },
    ]);
    expect(call(fetchMock, 0).url).toBe(
      'https://api.paystack.co/bank?country=nigeria&currency=NGN&perPage=100&use_cursor=true',
    );
    expect(call(fetchMock, 1).url).toContain('next=YmFuazoxNjk%3D');
  });

  it('resolves an account to its holder name', async () => {
    const fetchMock = respondInOrder([200, fixture('resolve-account')]);

    expect(await provider.resolveAccount('058', '0001234567')).toEqual({
      accountName: 'DOE JANE LOREN',
    });
    expect(call(fetchMock, 0).url).toBe(
      'https://api.paystack.co/bank/resolve?account_number=0001234567&bank_code=058',
    );
  });

  it('answers null when the bank has no such account', async () => {
    respondInOrder([422, fixture('resolve-account-not-found')]);
    expect(await provider.resolveAccount('058', '0000000001')).toBeNull();
  });

  it('keeps account numbers out of error messages', async () => {
    respondInOrder([503, { status: false, message: 'Down' }]);
    const error = await provider.resolveAccount('058', '0001234567').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaymentUnavailableError);
    expect((error as Error).message).toBe('Paystack GET /bank/resolve answered HTTP 503: Down');
  });
});

describe('Paystack webhook signatures', () => {
  const body = fixtureText('charge-success-dedicated-nuban');
  const raw = Buffer.from(body);
  const legacy = (payload: string, key = SECRET_KEY) =>
    createHmac('sha512', key).update(payload).digest('hex');
  const timestamped = (at: Date, key = SIGNING_SECRET) => {
    const t = Math.floor(at.getTime() / 1000);
    const hex = createHmac('sha512', key).update(`${t}.${body}`).digest('hex');
    return `t=${t},v1=whk_old:${'0'.repeat(128)},v1=whk_new:${hex}`;
  };

  it('accepts the legacy header signed with the secret key', () => {
    const webhook = provider.verifyWebhook(raw, { 'x-paystack-signature': legacy(body) });
    expect(webhook).toMatchObject({
      eventKey: 'charge.success:1504248187',
      eventType: 'charge.success',
    });
  });

  it('accepts the timestamped header when any v1 signature matches', () => {
    const webhook = signedProvider.verifyWebhook(raw, { 'paystack-signature': timestamped(NOW) });
    expect(webhook.eventType).toBe('charge.success');
  });

  it.each([
    ['no signature', {}],
    ['a legacy signature from another key', { 'x-paystack-signature': legacy(body, 'sk_test_x') }],
    ['a legacy signature of another body', { 'x-paystack-signature': legacy(`${body} `) }],
    ['a short legacy signature', { 'x-paystack-signature': 'abc' }],
    ['a timestamped header without a signing secret', { 'paystack-signature': timestamped(NOW) }],
  ])('without a signing secret rejects %s', (_name, headers: Record<string, string>) => {
    expect(() => provider.verifyWebhook(raw, headers)).toThrow(InvalidWebhookSignatureError);
  });

  it.each([
    ['no signature', {}],
    ['only a valid legacy signature', { 'x-paystack-signature': legacy(body) }],
    [
      'a timestamped signature from another secret',
      { 'paystack-signature': timestamped(NOW, 'whsec_x') },
    ],
    [
      'a replayed timestamped signature',
      { 'paystack-signature': timestamped(new Date(NOW.getTime() - 301_000)) },
    ],
  ])('with a signing secret rejects %s', (_name, headers: Record<string, string>) => {
    expect(() => signedProvider.verifyWebhook(raw, headers)).toThrow(InvalidWebhookSignatureError);
  });

  it('keys events without an id on the body hash', () => {
    const assigned = fixtureText('dedicatedaccount-assign-failed');
    const webhook = provider.verifyWebhook(Buffer.from(assigned), {
      'x-paystack-signature': legacy(assigned),
    });
    expect(webhook.eventKey).toMatch(/^dedicatedaccount\.assign\.failed:sha256:[0-9a-f]{64}$/);
  });
});

describe('Paystack events', () => {
  const event = (name: string) => {
    const { event: eventType, data } = fixture(name) as {
      event: string;
      data: Record<string, unknown>;
    };
    return toPaymentEvent(eventType, data);
  };

  it('reads a transfer into a dedicated account as a pay-in, in kobo', () => {
    expect(event('charge-success-dedicated-nuban')).toEqual({
      type: 'pay_in.succeeded',
      origin: 'collection_account',
      customerReference: 'CUS_xnxdt6s1zg1f4nx',
      reference: '1640115246',
      amountMinor: 50_000_000n,
      feeMinor: 30_000n,
      currency: 'NGN',
      paidAt: new Date('2026-12-11T12:15:46.000Z'),
      senderName: 'ACME PAYROLL LTD',
      senderBank: 'Demo Bank',
      narration: 'December salary',
    });
  });

  it('reads a card charge carrying our test pay-in metadata as a test pay-in', () => {
    expect(event('charge-success-test-pay-in')).toMatchObject({
      type: 'pay_in.succeeded',
      origin: 'admin_test',
      reference: '8e0f3c8a-1d2b-4c5e-9f60-7a8b9c0d1e2f',
      amountMinor: 25_000_000n,
      feeMinor: 200_000n,
    });
  });

  it('ignores charges through other channels', () => {
    expect(event('charge-success-card')).toEqual({
      type: 'ignored',
      reason: 'charge channel card',
    });
  });

  it('reads account assignment results', () => {
    expect(event('dedicatedaccount-assign-success')).toMatchObject({
      type: 'collection_account.assigned',
      customerReference: 'CUS_xnxdt6s1zg1f4nx',
      account: { accountNumber: '9930000737', bankName: 'Test Bank' },
    });
    expect(event('dedicatedaccount-assign-failed')).toEqual({
      type: 'collection_account.failed',
      customerReference: 'CUS_xnxdt6s1zg1f4nx',
      reason: 'Account number or BVN is incorrect',
    });
  });

  it('ignores events PaySplit does not act on', () => {
    expect(toPaymentEvent('subscription.create', {})).toEqual({
      type: 'ignored',
      reason: 'event subscription.create',
    });
  });

  it('throws on a known event it cannot read, so the job retries and alerts', () => {
    expect(() => toPaymentEvent('charge.success', { amount: '100' })).toThrow();
  });
});

describe('Paystack transfers', () => {
  const reference = '5f0f2b9e-0c83-4d55-9b8f-8b1d0c6f6a10';
  const request = {
    reference,
    amountMinor: 5_000_000n,
    currency: 'NGN',
    recipient: { name: 'MAMA ADA OKAFOR', bankCode: '058', accountNumber: '0123456789' },
    reason: 'Monthly upkeep',
  };

  it('creates the recipient, then sends from the balance with our reference', async () => {
    const fetchMock = respondInOrder(
      [201, fixture('transfer-recipient-created')],
      [200, fixture('transfer-queued')],
    );

    await expect(provider.initiateTransfer(request)).resolves.toEqual({
      reference,
      state: 'pending',
      providerTransferCode: 'TRF_v5tip3zx8nna9o78',
      feeMinor: null,
      failureReason: null,
    });
    expect(call(fetchMock, 0)).toMatchObject({
      url: 'https://api.paystack.co/transferrecipient',
      method: 'POST',
      body: {
        type: 'nuban',
        name: 'MAMA ADA OKAFOR',
        account_number: '0123456789',
        bank_code: '058',
        currency: 'NGN',
      },
    });
    expect(call(fetchMock, 1)).toMatchObject({
      url: 'https://api.paystack.co/transfer',
      method: 'POST',
      body: {
        source: 'balance',
        amount: 5_000_000,
        currency: 'NGN',
        recipient: 'RCP_t0ya41mp35flk40',
        reference,
        reason: 'Monthly upkeep',
      },
    });
  });

  it('reports an unknown outcome as unavailable, so the caller verifies before retrying', async () => {
    respondInOrder([201, fixture('transfer-recipient-created')], [502, { status: false }]);
    await expect(provider.initiateTransfer(request)).rejects.toBeInstanceOf(
      PaymentUnavailableError,
    );
  });

  it('verifies a transfer by reference, with its fee', async () => {
    const fetchMock = respondInOrder([200, fixture('transfer-verified-success')]);
    await expect(provider.verifyTransfer(reference)).resolves.toEqual({
      reference,
      state: 'successful',
      providerTransferCode: 'TRF_v5tip3zx8nna9o78',
      feeMinor: 2_500n,
      failureReason: null,
    });
    expect(call(fetchMock, 0).url).toBe(`https://api.paystack.co/transfer/verify/${reference}`);
  });

  it.each([404, 400])(
    'answers null for a reference Paystack never received (HTTP %i)',
    async (httpStatus) => {
      respondInOrder([httpStatus, fixture('transfer-not-found')]);
      await expect(provider.verifyTransfer(reference)).resolves.toBeNull();
    },
  );

  it('still throws when verify is refused for another reason', async () => {
    respondInOrder([400, { status: false, message: 'Invalid reference', code: 'invalid_params' }]);
    await expect(provider.verifyTransfer(reference)).rejects.toBeInstanceOf(PaymentRejectedError);
  });

  it('reads transfer webhooks by event, keeping the provider reason on failures', () => {
    const read = (name: string) => {
      const { event, data } = fixture(name) as { event: string; data: Record<string, unknown> };
      return toPaymentEvent(event, data);
    };
    expect(read('transfer-success')).toEqual({
      type: 'transfer.updated',
      transfer: {
        reference,
        state: 'successful',
        providerTransferCode: 'TRF_v5tip3zx8nna9o78',
        feeMinor: 2_500n,
        failureReason: null,
      },
    });
    expect(read('transfer-failed')).toMatchObject({
      transfer: { state: 'failed', failureReason: 'Account is dormant' },
    });
    expect(read('transfer-reversed')).toMatchObject({
      transfer: { state: 'reversed', failureReason: 'Beneficiary bank returned the funds' },
    });
  });
});

describe('Paystack test pay-ins', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const request = {
    reference: '8e0f3c8a-1d2b-4c5e-9f60-7a8b9c0d1e2f',
    amountMinor: 25_000_000n,
    currency: 'NGN',
    payerEmail: 'ada@example.com',
  };

  it('charges the published test card with our reference and metadata', async () => {
    const fetchMock = respondInOrder([200, fixture('charge-test-card-success')]);
    await expect(provider.startTestPayIn(request)).resolves.toEqual({
      reference: request.reference,
      state: 'successful',
      failureReason: null,
    });
    expect(call(fetchMock, 0)).toEqual({
      url: 'https://api.paystack.co/charge',
      method: 'POST',
      auth: `Bearer ${SECRET_KEY}`,
      body: {
        email: 'ada@example.com',
        amount: '25000000',
        currency: 'NGN',
        reference: request.reference,
        card: { number: '4084084084084081', cvv: '408', expiry_month: '12', expiry_year: '2028' },
        metadata: { paysplit_pay_in: 'admin_test' },
      },
    });
  });

  it('refuses to run with live keys', async () => {
    const live = createPaystackPaymentProvider({ ...config, secretKey: 'sk_live_unit' });
    const fetchMock = respondInOrder();
    expect(live.testMode).toBe(false);
    await expect(live.startTestPayIn(request)).rejects.toBeInstanceOf(PaymentRejectedError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a charge that asks for a PIN or OTP as failed', async () => {
    respondInOrder([
      200,
      { status: true, data: { reference: request.reference, status: 'send_otp' } },
    ]);
    await expect(provider.startTestPayIn(request)).resolves.toMatchObject({ state: 'failed' });
  });

  it('verifies by reference, and answers null when Paystack never got it', async () => {
    const fetchMock = respondInOrder(
      [200, fixture('charge-test-card-success')],
      [400, fixture('transaction-not-found')],
    );
    await expect(provider.verifyTestPayIn(request.reference)).resolves.toMatchObject({
      state: 'successful',
    });
    expect(call(fetchMock, 0).url).toBe(
      `https://api.paystack.co/transaction/verify/${request.reference}`,
    );
    await expect(provider.verifyTestPayIn(request.reference)).resolves.toBeNull();
  });
});
