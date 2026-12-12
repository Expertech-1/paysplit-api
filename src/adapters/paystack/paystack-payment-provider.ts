import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  InvalidWebhookSignatureError,
  PaymentRejectedError,
  PaymentUnavailableError,
  type CollectionAccount,
  type PaymentEvent,
  type PaymentProvider,
  type TestPayInResult,
  type TransferResult,
  type VerifiedWebhook,
} from '../../ports/payment-provider.js';

export interface PaystackConfig {
  baseUrl: string;
  secretKey: string;
  /** `whsec_` secret for the timestamped Paystack-Signature header, when one is generated. */
  webhookSigningSecret?: string | undefined;
  /** DVA bank: `test-bank` with test keys; `wema-bank` or `titan-paystack` live. */
  preferredBank: string;
  now?: () => Date;
}

const REQUEST_TIMEOUT_MS = 20_000;
/** Paystack-Signature timestamps older or newer than this are replays. */
const SIGNATURE_TOLERANCE_SECONDS = 300;

const envelope = z.object({
  status: z.boolean(),
  message: z.string().optional(),
  code: z.string().optional(),
  data: z.unknown().optional(),
  meta: z.unknown().optional(),
});

const customer = z.object({ id: z.number().int(), customer_code: z.string().min(1) });

const dedicatedAccount = z.object({
  id: z.union([z.number().int(), z.string()]),
  account_number: z.string().min(1),
  account_name: z.string().min(1),
  currency: z.string().length(3),
  active: z.boolean().optional(),
  bank: z.object({ name: z.string().min(1) }),
});

/** An accepted request whose account comes later (by webhook): no account number yet. */
const pendingDedicatedAccount = z.object({ account_number: z.null().optional() }).nullish();

const bankPage = z.object({
  status: z.literal(true),
  data: z.array(
    z.object({
      name: z.string().min(1),
      code: z.string().min(1),
      active: z.boolean(),
      type: z.string().nullish(),
    }),
  ),
  meta: z.object({ next: z.string().nullish() }).optional(),
});

/** Nigeria lists a few hundred banks; this bounds the cursor walk if the API misbehaves. */
const MAX_BANK_PAGES = 20;

const resolvedAccount = z.object({ account_name: z.string().min(1) });

const webhookBody = z.object({
  event: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
});

const customerRef = z.object({ customer_code: z.string().min(1) });

/** Set on the charges our test pay-ins make, so their webhooks can be told apart. */
const TEST_PAY_IN_METADATA = { paysplit_pay_in: 'admin_test' } as const;
const testPayInMetadata = z.object({ paysplit_pay_in: z.literal('admin_test') });

/**
 * Paystack's published test card that succeeds with no PIN or OTP
 * (https://paystack.com/docs/payments/test-payments). Works with test keys only.
 */
const TEST_CARD = { number: '4084084084084081', cvv: '408', expiry_month: '12' } as const;

/** POST /charge and GET /transaction/verify answers. */
const charge = z.object({
  reference: z.string().min(1),
  status: z.string().min(1),
  gateway_response: z.string().nullish(),
});

const chargeSuccess = z.object({
  reference: z.string().min(1),
  status: z.string(),
  channel: z.string().nullish(),
  amount: z.number().int().positive(),
  fees: z.number().int().nonnegative().nullish(),
  currency: z.string().length(3),
  paid_at: z.iso.datetime({ offset: true }),
  customer: customerRef,
  metadata: z.unknown().optional(),
  authorization: z
    .object({
      sender_name: z.string().nullish(),
      sender_bank: z.string().nullish(),
      narration: z.string().nullish(),
    })
    .nullish(),
});

const recipient = z.object({ recipient_code: z.string().min(1) });

/** Initiate, verify and transfer.* webhooks all carry this shape. */
const transfer = z.object({
  reference: z.string().min(1),
  status: z.string().min(1),
  transfer_code: z.string().nullish(),
  fee_charged: z.number().int().nonnegative().nullish(),
  gateway_response: z.string().nullish(),
});

const TRANSFER_EVENTS: Record<string, TransferResult['state']> = {
  'transfer.success': 'successful',
  'transfer.failed': 'failed',
  'transfer.reversed': 'reversed',
};

const assignSuccess = z.object({ customer: customerRef, dedicated_account: dedicatedAccount });

const assignFailed = z.object({
  customer: customerRef,
  identification: z.object({ reason: z.string().nullish() }).nullish(),
});

/** Paystack (https://paystack.com/docs/api): dedicated virtual accounts and webhooks. */
export function createPaystackPaymentProvider(config: PaystackConfig): PaymentProvider {
  const now = config.now ?? (() => new Date());
  const testMode = config.secretKey.startsWith('sk_test_');

  async function call(method: 'GET' | 'POST', path: string, body?: object): Promise<unknown> {
    return (await request(method, path, body)).data;
  }

  /** The whole envelope (`data` plus `meta`) of a successful response. */
  async function request(
    method: 'GET' | 'POST',
    path: string,
    body?: object,
  ): Promise<z.output<typeof envelope>> {
    // Queries can hold account numbers: errors name the endpoint only.
    const endpoint = `${method} ${path.split('?')[0] ?? path}`;
    let response: Response;
    try {
      response = await fetch(new URL(path, config.baseUrl), {
        method,
        headers: {
          Authorization: `Bearer ${config.secretKey}`,
          Accept: 'application/json',
          ...(body && { 'Content-Type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new PaymentUnavailableError(`Paystack ${endpoint} failed`, { cause: error });
    }
    const parsed = envelope.safeParse(await response.json().catch(() => null));
    const message = parsed.success ? parsed.data.message : undefined;
    // A bad key (401), throttling (429) and outages (5xx) are on our side or temporary. A 403 is
    // a feature the business lacks (e.g. "Dedicated NUBAN is not available"): retrying can't fix it.
    if (response.status >= 500 || [401, 429].includes(response.status) || !parsed.success) {
      throw new PaymentUnavailableError(
        `Paystack ${endpoint} answered HTTP ${response.status}${message ? `: ${message}` : ''}`,
      );
    }
    if (!response.ok || !parsed.data.status) {
      throw new PaymentRejectedError(
        message ?? `Paystack refused the request (${response.status})`,
        { httpStatus: response.status, providerCode: parsed.data.code },
      );
    }
    return parsed.data;
  }

  function read<T extends z.ZodType>(schema: T, value: unknown, what: string): z.output<T> {
    const result = schema.safeParse(value);
    if (!result.success)
      throw new PaymentUnavailableError(`Paystack returned an unreadable ${what}`);
    return result.data;
  }

  /** The configuration picks the scheme: with a signing secret only the timestamped header counts. */
  function hasValidSignature(rawBody: Buffer, headers: Record<string, string | undefined>) {
    const { webhookSigningSecret } = config;
    if (webhookSigningSecret) {
      const timestamped = headers['paystack-signature'] ?? '';
      return verifyTimestampedSignature(timestamped, rawBody, webhookSigningSecret, now());
    }
    const legacy = headers['x-paystack-signature'] ?? '';
    return safeEqualHex(legacy, hmacSha512(config.secretKey, rawBody));
  }

  return {
    name: 'paystack',

    async openCollectionAccount(holder) {
      const created = read(
        customer,
        await call('POST', '/customer', {
          email: holder.email,
          first_name: holder.firstName,
          last_name: holder.lastName,
          phone: holder.phoneNumber,
        }),
        'customer',
      );
      const customerReference = created.customer_code;

      const existing = read(
        z.array(dedicatedAccount),
        await call('GET', `/dedicated_account?active=true&customer=${created.id}`),
        'dedicated account list',
      );
      const [current] = existing;
      if (current) return { status: 'active', customerReference, account: toAccount(current) };

      const assigned = await call('POST', '/dedicated_account', {
        customer: customerReference,
        preferred_bank: config.preferredBank,
      });
      const account = dedicatedAccount.safeParse(assigned);
      if (account.success) {
        return { status: 'active', customerReference, account: toAccount(account.data) };
      }
      read(pendingDedicatedAccount, assigned, 'dedicated account');
      return { status: 'pending', customerReference };
    },

    async listBanks() {
      const banks = new Map<string, string>();
      let cursor: string | null | undefined;
      for (let page = 0; page < MAX_BANK_PAGES; page += 1) {
        const query = new URLSearchParams({
          country: 'nigeria',
          currency: 'NGN',
          perPage: '100',
          use_cursor: 'true',
          ...(cursor && { next: cursor }),
        });
        const result = read(
          bankPage,
          await request('GET', `/bank?${query.toString()}`),
          'bank list',
        );
        for (const bank of result.data) {
          if (bank.active && (bank.type ?? 'nuban') === 'nuban') banks.set(bank.code, bank.name);
        }
        cursor = result.meta?.next;
        if (!cursor) break;
      }
      return [...banks]
        .map(([code, name]) => ({ code, name }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async resolveAccount(bankCode, accountNumber) {
      const query = new URLSearchParams({ account_number: accountNumber, bank_code: bankCode });
      try {
        const account = read(
          resolvedAccount,
          await call('GET', `/bank/resolve?${query.toString()}`),
          'account',
        );
        return { accountName: account.account_name };
      } catch (error) {
        // Paystack answers 422 (or 400 for a bad bank code) when there is no such account.
        if (error instanceof PaymentRejectedError) return null;
        throw error;
      }
    },

    async initiateTransfer(request) {
      const { recipient_code: recipientCode } = read(
        recipient,
        await call('POST', '/transferrecipient', {
          type: 'nuban',
          name: request.recipient.name,
          account_number: request.recipient.accountNumber,
          bank_code: request.recipient.bankCode,
          currency: request.currency,
        }),
        'transfer recipient',
      );
      const started = read(
        transfer,
        await call('POST', '/transfer', {
          source: 'balance',
          amount: toProviderAmount(request.amountMinor),
          currency: request.currency,
          recipient: recipientCode,
          reference: request.reference,
          reason: request.reason,
        }),
        'transfer',
      );
      return toTransferResult(started, transferState(started.status));
    },

    async verifyTransfer(reference) {
      try {
        const found = read(
          transfer,
          await call('GET', `/transfer/verify/${encodeURIComponent(reference)}`),
          'transfer',
        );
        return toTransferResult(found, transferState(found.status));
      } catch (error) {
        // Paystack answers "not found" with a 404 or a 400 coded not_found.
        if (
          error instanceof PaymentRejectedError &&
          (error.httpStatus === 404 || error.providerCode === 'not_found')
        ) {
          return null;
        }
        throw error;
      }
    },

    testMode,

    async startTestPayIn(request) {
      if (!testMode) throw new PaymentRejectedError('Test pay-ins need Paystack test keys');
      const started = read(
        charge,
        await call('POST', '/charge', {
          email: request.payerEmail,
          amount: String(toProviderAmount(request.amountMinor)),
          currency: request.currency,
          reference: request.reference,
          card: { ...TEST_CARD, expiry_year: String(now().getUTCFullYear() + 2) },
          metadata: TEST_PAY_IN_METADATA,
        }),
        'charge',
      );
      return toTestPayInResult(started);
    },

    async verifyTestPayIn(reference) {
      try {
        const found = read(
          charge,
          await call('GET', `/transaction/verify/${encodeURIComponent(reference)}`),
          'transaction',
        );
        return toTestPayInResult(found);
      } catch (error) {
        // Paystack answers an unknown reference with a 404, or a 400 coded not_found.
        if (
          error instanceof PaymentRejectedError &&
          (error.httpStatus === 404 || error.providerCode?.includes('not_found') === true)
        ) {
          return null;
        }
        throw error;
      }
    },

    verifyWebhook(rawBody, headers) {
      if (!hasValidSignature(rawBody, headers)) throw new InvalidWebhookSignatureError();
      let json: unknown;
      try {
        json = JSON.parse(rawBody.toString('utf8'));
      } catch {
        throw new InvalidWebhookSignatureError('Signed webhook body is not JSON');
      }
      const body = webhookBody.safeParse(json);
      if (!body.success) throw new InvalidWebhookSignatureError('Signed webhook has no event');
      return {
        eventKey: webhookEventKey(body.data.event, body.data.data, rawBody),
        eventType: body.data.event,
        payload: body.data.data,
      };
    },

    toPaymentEvent({ eventType, payload }) {
      return toPaymentEvent(eventType, payload);
    },
  };
}

function toAccount(account: z.output<typeof dedicatedAccount>): CollectionAccount {
  return {
    providerAccountId: String(account.id),
    accountNumber: account.account_number,
    accountName: account.account_name,
    bankName: account.bank.name,
    currency: account.currency,
  };
}

/**
 * Paystack transfer statuses: `otp` waits for a dashboard approval (turn transfer OTP off for
 * automatic payouts), so it stays pending rather than being reported as a failure.
 */
function transferState(status: string): TransferResult['state'] {
  switch (status) {
    case 'success':
      return 'successful';
    case 'failed':
    case 'abandoned':
    case 'rejected':
    case 'blocked':
      return 'failed';
    case 'reversed':
      return 'reversed';
    default:
      return 'pending';
  }
}

function toTransferResult(
  data: z.output<typeof transfer>,
  state: TransferResult['state'],
): TransferResult {
  return {
    reference: data.reference,
    state,
    providerTransferCode: data.transfer_code ?? null,
    feeMinor:
      data.fee_charged === null || data.fee_charged === undefined ? null : BigInt(data.fee_charged),
    failureReason:
      state === 'failed' || state === 'reversed'
        ? (data.gateway_response ?? 'The bank did not accept the transfer.')
        : null,
  };
}

/**
 * Charge statuses: `success` and `failed` are final; `pending`/`ongoing`/`processing` are on their
 * way. Anything else asks for a PIN, OTP or redirect, which a server-side test pay-in cannot give.
 */
function toTestPayInResult(data: z.output<typeof charge>): TestPayInResult {
  switch (data.status) {
    case 'success':
      return { reference: data.reference, state: 'successful', failureReason: null };
    case 'pending':
    case 'ongoing':
    case 'processing':
    case 'queued':
      return { reference: data.reference, state: 'pending', failureReason: null };
    case 'failed':
    case 'abandoned':
    case 'reversed':
      return {
        reference: data.reference,
        state: 'failed',
        failureReason: data.gateway_response ?? `The charge ${data.status}.`,
      };
    default:
      return {
        reference: data.reference,
        state: 'failed',
        failureReason: `The charge asked for ${data.status}, which a test pay-in cannot give.`,
      };
  }
}

/** Paystack takes amounts as JSON numbers; ours are bigint and capped far below 2^53. */
function toProviderAmount(amountMinor: bigint): number {
  if (amountMinor <= 0n || amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Transfer amount is out of range');
  }
  return Number(amountMinor);
}

/** Maps a verified webhook onto what PaySplit acts on. Throws if a known event is malformed. */
export function toPaymentEvent(
  eventType: VerifiedWebhook['eventType'],
  payload: VerifiedWebhook['payload'],
): PaymentEvent {
  switch (eventType) {
    case 'charge.success': {
      const charge = chargeSuccess.parse(payload);
      const origin =
        charge.channel === 'dedicated_nuban'
          ? 'collection_account'
          : testPayInMetadata.safeParse(charge.metadata).success
            ? 'admin_test'
            : undefined;
      if (!origin) {
        return { type: 'ignored', reason: `charge channel ${charge.channel ?? 'unknown'}` };
      }
      if (charge.status !== 'success') {
        return { type: 'ignored', reason: `charge status ${charge.status}` };
      }
      return {
        type: 'pay_in.succeeded',
        origin,
        customerReference: charge.customer.customer_code,
        reference: charge.reference,
        amountMinor: BigInt(charge.amount),
        feeMinor: BigInt(charge.fees ?? 0),
        currency: charge.currency,
        paidAt: new Date(charge.paid_at),
        senderName: charge.authorization?.sender_name ?? null,
        senderBank: charge.authorization?.sender_bank ?? null,
        narration: charge.authorization?.narration ?? null,
      };
    }
    case 'dedicatedaccount.assign.success': {
      const event = assignSuccess.parse(payload);
      return {
        type: 'collection_account.assigned',
        customerReference: event.customer.customer_code,
        account: toAccount(event.dedicated_account),
      };
    }
    case 'dedicatedaccount.assign.failed': {
      const event = assignFailed.parse(payload);
      return {
        type: 'collection_account.failed',
        customerReference: event.customer.customer_code,
        reason: event.identification?.reason ?? 'The provider could not assign an account.',
      };
    }
    case 'transfer.success':
    case 'transfer.failed':
    case 'transfer.reversed': {
      const state = TRANSFER_EVENTS[eventType];
      if (!state) throw new Error(`No transfer state for ${eventType}`);
      return {
        type: 'transfer.updated',
        transfer: toTransferResult(transfer.parse(payload), state),
      };
    }
    default:
      return { type: 'ignored', reason: `event ${eventType}` };
  }
}

/**
 * Paystack sends no event id. Resources with an id (charges, transfers) key on event + id;
 * anything else on the body's hash, which a retried delivery repeats exactly.
 */
function webhookEventKey(event: string, data: Record<string, unknown>, rawBody: Buffer): string {
  const id = data.id;
  if (typeof id === 'number' || (typeof id === 'string' && id !== '')) return `${event}:${id}`;
  return `${event}:sha256:${createHash('sha256').update(rawBody).digest('hex')}`;
}

function hmacSha512(key: string, payload: Buffer | string): string {
  return createHmac('sha512', key).update(payload).digest('hex');
}

function safeEqualHex(received: string, expected: string): boolean {
  const a = Buffer.from(received.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** `t=<unix seconds>,v1=<key id>:<hex>[,v1=...]`, signed over `<t>.<raw body>`. */
function verifyTimestampedSignature(
  header: string,
  rawBody: Buffer,
  secret: string,
  now: Date,
): boolean {
  const parts = header.split(',').map((part) => part.trim().split('='));
  const timestamp = Number(parts.find(([name]) => name === 't')?.[1]);
  if (!Number.isInteger(timestamp)) return false;
  if (Math.abs(now.getTime() / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = hmacSha512(secret, Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]));
  return parts
    .filter(([name]) => name === 'v1')
    .some(([, value]) => safeEqualHex(value?.split(':').at(-1) ?? '', expected));
}
