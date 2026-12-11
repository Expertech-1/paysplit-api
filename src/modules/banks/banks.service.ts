import * as Sentry from '@sentry/node';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import {
  PaymentUnavailableError,
  type Bank,
  type PaymentProvider,
} from '../../ports/payment-provider.js';
import type { ResolvedAccountDto } from './banks.schemas.js';

/** The bank list changes rarely; a day-old copy is fine and spares the provider. */
const BANK_LIST_TTL_MS = 24 * 60 * 60 * 1000;

export interface BanksService {
  list(): Promise<Bank[]>;
  /** Looks the account up at its bank; 422 ACCOUNT_NOT_FOUND when there is none. */
  resolve(bankCode: string, accountNumber: string): Promise<ResolvedAccountDto>;
}

function banksUnavailable(): AppError {
  return new AppError(
    'PAYMENTS_UNAVAILABLE',
    503,
    'Bank details cannot be checked right now. Please try again in a few minutes.',
  );
}

export function createBanksService(deps: {
  provider: PaymentProvider | undefined;
  logger: Logger;
  now?: () => number;
}): BanksService {
  const now = deps.now ?? Date.now;
  let cached: { banks: Bank[]; expiresAt: number } | undefined;

  /** Runs a provider call, turning an outage into a clear 503 that still reaches Sentry. */
  async function fromProvider<T>(call: (provider: PaymentProvider) => Promise<T>): Promise<T> {
    if (!deps.provider) throw banksUnavailable();
    try {
      return await call(deps.provider);
    } catch (error) {
      if (!(error instanceof PaymentUnavailableError)) throw error;
      deps.logger.error({ err: error }, 'Payment provider unavailable for a bank lookup');
      Sentry.captureException(error);
      throw banksUnavailable();
    }
  }

  async function list(): Promise<Bank[]> {
    if (cached && cached.expiresAt > now()) return cached.banks;
    const banks = await fromProvider((provider) => provider.listBanks());
    cached = { banks, expiresAt: now() + BANK_LIST_TTL_MS };
    return banks;
  }

  return {
    list,

    async resolve(bankCode, accountNumber) {
      const bank = (await list()).find((candidate) => candidate.code === bankCode);
      if (!bank) {
        throw new AppError('VALIDATION_ERROR', 400, 'Some fields are invalid.', {
          bankCode: 'Choose a bank from the list.',
        });
      }
      const account = await fromProvider((provider) =>
        provider.resolveAccount(bank.code, accountNumber),
      );
      if (!account) {
        throw new AppError(
          'ACCOUNT_NOT_FOUND',
          422,
          'We could not find that account. Check the bank and account number.',
          { accountNumber: 'No account with this number at the chosen bank.' },
        );
      }
      return { bankCode: bank.code, bankName: bank.name, accountName: account.accountName };
    },
  };
}
