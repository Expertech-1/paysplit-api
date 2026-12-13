import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  InvalidWebhookSignatureError,
  PaymentRejectedError,
  PaymentUnavailableError,
  type CollectionAccountResult,
  type PayInEvent,
  type PaymentEvent,
  type PaymentProvider,
  type TestPayInResult,
  type TransferResult,
  type VerifiedWebhook,
} from '../../ports/payment-provider.js';

export interface HepaidConfig {
  baseUrl: string;
  /** `hp_test_sk_...` (sandbox) or `hp_live_sk_...`: the key decides the mode. */
  secretKey: string;
  /** The endpoint's `whsec_` signing secret. Without it no webhook is accepted. */
  webhookSecret?: string | undefined;
  now?: () => Date;
}

/** The header HePaid signs every webhook delivery with. */
export const HEPAID_SIGNATURE_HEADER = 'hepaid-signature';

const REQUEST_TIMEOUT_MS = 20_000;
/** HePaid does not enforce a window; its docs suggest five minutes against replays. */
const SIGNATURE_TOLERANCE_SECONDS = 300;
/** Recipient banks show the narration; HePaid caps it at 100 characters. */
const MAX_NARRATION_LENGTH = 100;

/** Every response: `{ success, data, error }`. Branch on `error.code`, never the message. */
const envelope = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string().nullish() }).nullish(),
});

/** Codes HePaid answers when trying again later can succeed. */
const TEMPORARY_ERROR_CODES = new Set([
  'idempotency_in_progress',
  'rate_limited',
  'internal_error',
  'gateway_unavailable',
]);

const virtualAccount = z.object({
  id: z.string().min(1),
  reference: z.string().min(1),
  status: z.enum(['Pending', 'Active', 'Deallocated', 'Failed']),
  currency: z.string().length(3),
  accountName: z.string().nullish(),
  accounts: z.array(
    z.object({
      bankCode: z.string().min(1),
      bankName: z.string().min(1),
      accountNumber: z.string().min(1),
      accountName: z.string().nullish(),
    }),
  ),
  failureReason: z.string().nullish(),
});

const bankList = z.array(z.object({ code: z.string().min(1), name: z.string().min(1) }));

const resolvedAccount = z.object({ accountName: z.string().min(1) });

/**
 * Statuses stay open strings: the key is shared with other products, whose events must be
 * ignored rather than fail to parse, and a status HePaid adds later reads as still pending.
 */
const transfer = z.object({
  id: z.string().min(1),
  reference: z.string().min(1),
  status: z.string().min(1),
  fee: z.number().int().nonnegative().nullish(),
  failureReason: z.string().nullish(),
});

/** Set on the payments our test pay-ins create, so their webhooks can be told apart. */
const TEST_PAY_IN_METADATA = { paysplit_pay_in: 'admin_test' } as const;
const testPayInMetadata = z.object({ paysplit_pay_in: z.literal('admin_test') });

const transaction = z.object({
  id: z.string().min(1),
  reference: z.string().min(1),
  status: z.string().min(1),
  amount: z.number().int().positive(),
  currency: z.string().length(3),
  fee: z.number().int().nonnegative().nullish(),
  feeBearer: z.enum(['Organization', 'Customer']).nullish(),
  description: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
  checkoutUrl: z.string().nullish(),
  paidAt: z.iso.datetime({ offset: true }).nullish(),
  failureReason: z.string().nullish(),
  createdAt: z.iso.datetime({ offset: true }),
  sender: z.object({ accountName: z.string().nullish(), bankCode: z.string().nullish() }).nullish(),
});

/** How many recent credits each poll reads: far more than one account receives between polls. */
const POLLED_CREDITS = 20;

const transactionPage = z.object({ items: z.array(transaction) });

const webhookBody = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
});

const virtualAccountCredited = z.object({
  transaction,
  virtualAccount: z.object({ reference: z.string().min(1) }),
});

const TRANSFER_EVENTS = new Set(['transfer.succeeded', 'transfer.failed', 'transfer.reversed']);

/**
 * HePaid (https://hepaid-docs.tobee.dev): virtual accounts as salary accounts, transfers,
 * hosted-checkout test pay-ins and signed webhooks. Every write sends an Idempotency-Key derived
 * from our own reference, so a retried request never creates a second account or payout.
 */
export function createHepaidPaymentProvider(config: HepaidConfig): PaymentProvider {
  const now = config.now ?? (() => new Date());
  const testMode = config.secretKey.startsWith('hp_test_');

  async function call(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: object; idempotencyKey?: string } = {},
  ): Promise<unknown> {
    // Queries can hold account numbers: errors name the endpoint only.
    const endpoint = `${method} ${path.split('?')[0] ?? path}`;
    let response: Response;
    try {
      response = await fetch(new URL(`v1${path}`, `${config.baseUrl.replace(/\/+$/, '')}/`), {
        method,
        headers: {
          Authorization: `Bearer ${config.secretKey}`,
          Accept: 'application/json',
          ...(options.body && { 'Content-Type': 'application/json' }),
          ...(options.idempotencyKey && { 'Idempotency-Key': options.idempotencyKey }),
        },
        ...(options.body && { body: JSON.stringify(options.body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new PaymentUnavailableError(`HePaid ${endpoint} failed`, { cause: error });
    }
    const parsed = envelope.safeParse(await response.json().catch(() => null));
    const code = parsed.success ? parsed.data.error?.code : undefined;
    // Bad keys (401/403), throttling, outages and requests still in flight are on our side or
    // temporary: the caller retries, and verifies before any retry that moves money.
    if (
      !parsed.success ||
      response.status >= 500 ||
      [401, 403, 429].includes(response.status) ||
      (code !== undefined && TEMPORARY_ERROR_CODES.has(code))
    ) {
      throw new PaymentUnavailableError(
        `HePaid ${endpoint} answered HTTP ${response.status}${code ? ` (${code})` : ''}`,
      );
    }
    if (!response.ok || !parsed.data.success) {
      throw new PaymentRejectedError(
        parsed.data.error?.message ?? `HePaid refused the request (${response.status})`,
        { httpStatus: response.status, providerCode: code },
      );
    }
    return parsed.data.data;
  }

  function read<T extends z.ZodType>(schema: T, value: unknown, what: string): z.output<T> {
    const result = schema.safeParse(value);
    if (!result.success) throw new PaymentUnavailableError(`HePaid returned an unreadable ${what}`);
    return result.data;
  }

  /** Null when HePaid has nothing under the reference. */
  async function findOrNull<T>(lookup: () => Promise<T>): Promise<T | null> {
    try {
      return await lookup();
    } catch (error) {
      if (error instanceof PaymentRejectedError && error.providerCode === 'not_found') return null;
      throw error;
    }
  }

  function hasValidSignature(rawBody: Buffer, header: string | undefined): boolean {
    if (!config.webhookSecret || !header) return false;
    const parts = header.split(',').map((part) => part.trim().split('='));
    const timestamp = Number(parts.find(([name]) => name === 't')?.[1]);
    if (!Number.isInteger(timestamp)) return false;
    if (Math.abs(now().getTime() / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
    const expected = createHmac('sha256', config.webhookSecret)
      .update(Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]))
      .digest('hex');
    return parts
      .filter(([name]) => name === 'v1')
      .some(([, value]) => safeEqualHex(value ?? '', expected));
  }

  return {
    name: 'hepaid',

    async openCollectionAccount(holder) {
      const created = read(
        virtualAccount,
        await call('POST', '/virtual-accounts', {
          idempotencyKey: holder.reference,
          body: {
            reference: holder.reference,
            customer: {
              email: holder.email,
              name: `${holder.firstName} ${holder.lastName}`,
              externalId: holder.userId,
            },
            accountName: `${holder.firstName} ${holder.lastName}`,
            currency: 'NGN',
            identity: {
              type: holder.identity.type === 'bvn' ? 'Bvn' : 'Nin',
              number: holder.identity.number,
            },
          },
        }),
        'virtual account',
      );
      return toCollectionAccountResult(created);
    },

    async findCollectionAccount(reference) {
      return findOrNull(async () =>
        toCollectionAccountResult(
          read(
            virtualAccount,
            await call('GET', `/virtual-accounts/${encodeURIComponent(reference)}`),
            'virtual account',
          ),
        ),
      );
    },

    async listCollectionAccountPayIns(reference) {
      const query = new URLSearchParams({ page: '1', pageSize: String(POLLED_CREDITS) });
      const page = await findOrNull(async () =>
        read(
          transactionPage,
          await call(
            'GET',
            `/virtual-accounts/${encodeURIComponent(reference)}/transactions?${query.toString()}`,
          ),
          'account credits',
        ),
      );
      return (page?.items ?? [])
        .filter((credit) => credit.status === 'Succeeded')
        .map((credit) => toPayInEvent(credit, 'collection_account', reference));
    },

    async listBanks() {
      const banks = read(bankList, await call('GET', '/banks?currency=NGN'), 'bank list');
      const byCode = new Map(banks.map((bank) => [bank.code, bank.name]));
      return [...byCode]
        .map(([code, name]) => ({ code, name }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async resolveAccount(bankCode, accountNumber) {
      const query = new URLSearchParams({ currency: 'NGN', bankCode, accountNumber });
      try {
        const account = read(
          resolvedAccount,
          await call('GET', `/banks/resolve?${query.toString()}`),
          'account',
        );
        return { accountName: account.accountName };
      } catch (error) {
        // invalid_recipient (422) or a malformed number (400): the bank has no such account.
        if (error instanceof PaymentRejectedError) return null;
        throw error;
      }
    },

    async initiateTransfer(request) {
      const started = read(
        transfer,
        await call('POST', '/transfers', {
          idempotencyKey: request.reference,
          body: {
            reference: request.reference,
            narration: request.reason.slice(0, MAX_NARRATION_LENGTH),
            amount: toProviderAmount(request.amountMinor),
            currency: request.currency,
            recipient: {
              bankCode: request.recipient.bankCode,
              accountNumber: request.recipient.accountNumber,
              accountName: request.recipient.name,
            },
          },
        }),
        'transfer',
      );
      return toTransferResult(started);
    },

    async verifyTransfer(reference) {
      return findOrNull(async () =>
        toTransferResult(
          read(
            transfer,
            await call('GET', `/transfers/${encodeURIComponent(reference)}`),
            'transfer',
          ),
        ),
      );
    },

    testMode,

    async startTestPayIn(request) {
      if (!testMode) throw new PaymentRejectedError('Test pay-ins need a HePaid test key');
      const created = read(
        transaction,
        await call('POST', '/transactions', {
          idempotencyKey: request.reference,
          body: {
            reference: request.reference,
            amount: toProviderAmount(request.amountMinor),
            currency: request.currency,
            customer: { email: request.payer.email, name: request.payer.name },
            description: 'PaySplit test salary payment',
            callbackUrl: request.returnUrl,
            metadata: TEST_PAY_IN_METADATA,
            channels: ['Card'],
          },
        }),
        'transaction',
      );
      return toTestPayInResult(created);
    },

    async verifyTestPayIn(reference) {
      return findOrNull(async () =>
        toTestPayInResult(
          read(
            transaction,
            // A fresh key per check: verify asks the gateway again, it changes nothing.
            await call('POST', `/transactions/${encodeURIComponent(reference)}/verify`, {
              idempotencyKey: randomUUID(),
            }),
            'transaction',
          ),
        ),
      );
    },

    verifyWebhook(rawBody, headers) {
      if (!hasValidSignature(rawBody, headers[HEPAID_SIGNATURE_HEADER])) {
        throw new InvalidWebhookSignatureError();
      }
      let json: unknown;
      try {
        json = JSON.parse(rawBody.toString('utf8'));
      } catch {
        throw new InvalidWebhookSignatureError('Signed webhook body is not JSON');
      }
      const body = webhookBody.safeParse(json);
      if (!body.success) throw new InvalidWebhookSignatureError('Signed webhook has no event');
      // The event id stays the same across retries and manual resends.
      return { eventKey: body.data.id, eventType: body.data.type, payload: body.data.data };
    },

    toPaymentEvent({ eventType, payload }) {
      return toPaymentEvent(eventType, payload);
    },
  };
}

/**
 * Monnify's Wema Bank number: the sandbox's bank simulator pays into it, so test pay-ins work
 * (https://hepaid-docs.tobee.dev/webhooks.md, "Try it in test mode").
 */
const PREFERRED_BANK_CODE = '035';

/** A virtual account lists one number per partner bank; PaySplit shows one. */
function toCollectionAccountResult(
  account: z.output<typeof virtualAccount>,
): CollectionAccountResult {
  const number =
    account.accounts.find((entry) => entry.bankCode === PREFERRED_BANK_CODE) ?? account.accounts[0];
  switch (account.status) {
    case 'Active':
      if (!number) return { status: 'pending' };
      return {
        status: 'active',
        account: {
          providerAccountId: account.id,
          accountNumber: number.accountNumber,
          // Per-bank names can be cut short in the sandbox; the account's own name is whole.
          accountName: account.accountName ?? number.accountName ?? '',
          bankName: number.bankName,
          currency: account.currency,
        },
      };
    case 'Pending':
      return { status: 'pending' };
    case 'Failed':
    case 'Deallocated':
      return {
        status: 'failed',
        reason: account.failureReason ?? `The account is ${account.status.toLowerCase()}.`,
      };
  }
}

function toTransferResult(data: z.output<typeof transfer>): TransferResult {
  const state = transferState(data.status);
  return {
    reference: data.reference,
    state,
    providerTransferCode: data.id,
    feeMinor: data.fee === null || data.fee === undefined ? null : BigInt(data.fee),
    failureReason:
      state === 'failed' || state === 'reversed'
        ? (data.failureReason ?? 'The bank did not accept the transfer.')
        : null,
  };
}

function transferState(status: string): TransferResult['state'] {
  switch (status) {
    case 'Succeeded':
      return 'successful';
    case 'Failed':
      return 'failed';
    case 'Reversed':
      return 'reversed';
    default:
      return 'pending';
  }
}

/** `Pending`, and any status HePaid adds later, is checked again. */
function toTestPayInResult(data: z.output<typeof transaction>): TestPayInResult {
  switch (data.status) {
    case 'Succeeded':
    case 'PartiallyRefunded':
    case 'Refunded':
      return {
        reference: data.reference,
        state: 'successful',
        payIn: toPayInEvent(data, 'admin_test', data.reference),
        checkoutUrl: null,
        failureReason: null,
      };
    case 'Failed':
    case 'Abandoned':
      return {
        reference: data.reference,
        state: 'failed',
        payIn: null,
        checkoutUrl: null,
        failureReason: data.failureReason ?? `The payment was ${data.status.toLowerCase()}.`,
      };
    default:
      return {
        reference: data.reference,
        state: 'pending',
        payIn: null,
        checkoutUrl: data.checkoutUrl ?? null,
        failureReason: null,
      };
  }
}

/** HePaid takes amounts as JSON integers; ours are bigint and capped far below 2^53. */
function toProviderAmount(amountMinor: bigint): number {
  if (amountMinor <= 0n || amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Amount is out of range');
  }
  return Number(amountMinor);
}

/** A webhook's payment as a pay-in, once it succeeded. */
function toPayIn(
  data: z.output<typeof transaction>,
  origin: PayInEvent['origin'],
  customerReference: string,
): PaymentEvent {
  if (data.status !== 'Succeeded') {
    return { type: 'ignored', reason: `payment status ${data.status}` };
  }
  return toPayInEvent(data, origin, customerReference);
}

/**
 * What PaySplit is owed from a successful payment: the fee is ours unless the payer paid it. A
 * bank transfer into a virtual account is known by HePaid's id; a test pay-in by our reference.
 */
function toPayInEvent(
  data: z.output<typeof transaction>,
  origin: PayInEvent['origin'],
  customerReference: string,
): PayInEvent {
  return {
    type: 'pay_in.succeeded',
    origin,
    customerReference,
    reference: origin === 'admin_test' ? data.reference : data.id,
    amountMinor: BigInt(data.amount),
    feeMinor: data.feeBearer === 'Customer' ? 0n : BigInt(data.fee ?? 0),
    currency: data.currency,
    paidAt: new Date(data.paidAt ?? data.createdAt),
    senderName: data.sender?.accountName ?? null,
    senderBank: data.sender?.bankCode ?? null,
    narration: origin === 'collection_account' ? (data.description ?? null) : null,
  };
}

/**
 * Maps a verified webhook onto what PaySplit acts on. Throws if a known event is malformed.
 * The key is shared with other products' events, so anything PaySplit did not start is ignored
 * by the services that look the reference up.
 */
export function toPaymentEvent(
  eventType: VerifiedWebhook['eventType'],
  payload: VerifiedWebhook['payload'],
): PaymentEvent {
  if (eventType === 'virtual_account.credited') {
    const event = virtualAccountCredited.parse(payload);
    return toPayIn(event.transaction, 'collection_account', event.virtualAccount.reference);
  }
  if (eventType === 'payment.succeeded') {
    // Other products' payments arrive too: look for our marker before reading the rest.
    if (!testPayInMetadata.safeParse(payload.metadata).success) {
      return { type: 'ignored', reason: 'payment not started by a PaySplit test pay-in' };
    }
    const payment = transaction.parse(payload);
    return toPayIn(payment, 'admin_test', payment.reference);
  }
  if (TRANSFER_EVENTS.has(eventType)) {
    return { type: 'transfer.updated', transfer: toTransferResult(transfer.parse(payload)) };
  }
  return { type: 'ignored', reason: `event ${eventType}` };
}

function safeEqualHex(received: string, expected: string): boolean {
  const a = Buffer.from(received.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
