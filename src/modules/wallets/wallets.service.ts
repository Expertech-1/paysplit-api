import type { Database, Executor } from '../../db/client.js';
import type { Wallet } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError, emailNotVerified, unauthenticated } from '../../lib/errors.js';
import { toMoney } from '../../openapi/common.js';
import { internalTransferPosting } from '../../core/ledger/internal-transfer.js';
import { assertKycApproved } from '../kyc/kyc.service.js';
import { findSalaryAccountForUpdate } from '../salary-accounts/salary-accounts.repository.js';
import { recordAuditEvent, type AuditAction } from '../audit/audit.repository.js';
import {
  createLedgerAccount,
  findLedgerTransactionId,
  getLedgerAccountBalance,
  getLedgerTransaction,
  getLedgerAccountBalances,
  insertLedgerPosting,
} from '../ledger/ledger.repository.js';
import { COUNTRIES, isCountryCode } from '../users/countries.js';
import { findUserById } from '../users/users.repository.js';
import {
  findWallet,
  findWalletForUpdate,
  insertWallet,
  listWallets,
  softDeleteWallet,
  updateWallet,
  type WalletFields,
} from './wallets.repository.js';
import type {
  CreateWalletInput,
  UpdateWalletInput,
  WalletDto,
  WithdrawFromWalletInput,
  WalletListDto,
} from './wallets.schemas.js';

export interface WalletsService {
  list(userId: string): Promise<WalletListDto>;
  get(userId: string, id: string): Promise<WalletDto>;
  create(userId: string, input: CreateWalletInput, context: RequestContext): Promise<WalletDto>;
  update(
    userId: string,
    id: string,
    input: UpdateWalletInput,
    context: RequestContext,
  ): Promise<WalletDto>;
  remove(userId: string, id: string, context: RequestContext): Promise<void>;
  /** FR-11: moves money from the wallet back to the salary account. KYC approved only. */
  withdraw(
    userId: string,
    id: string,
    input: WithdrawFromWalletInput,
    context: RequestContext,
  ): Promise<WalletDto>;
}

/**
 * FR-09/10. A wallet is a ledger account of the user's; creating or editing one moves no money,
 * so it needs a verified email and a country (for the currency) but not KYC (FR-06).
 */
export function createWalletsService(deps: {
  db: Database;
  /** Removes the wallet's split rule in the same transaction as the wallet. */
  onRemoved: (tx: Executor, wallet: Wallet) => Promise<void>;
}): WalletsService {
  const { db, onRemoved } = deps;

  async function currencyFor(userId: string): Promise<string> {
    const user = await findUserById(db, userId);
    if (!user) throw unauthenticated();
    if (!user.emailVerifiedAt) throw emailNotVerified();
    if (!isCountryCode(user.country)) {
      throw new AppError(
        'PROFILE_INCOMPLETE',
        409,
        'Set your country in your profile before creating a wallet.',
      );
    }
    return COUNTRIES[user.country].currency;
  }

  async function audit(
    tx: Executor,
    action: AuditAction,
    actor: { userId: string; context: RequestContext },
    walletId: string,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await recordAuditEvent(tx, {
      action,
      actorUserId: actor.userId,
      context: actor.context,
      subjectType: 'wallet',
      subjectId: walletId,
      metadata,
    });
  }

  async function mustFind(userId: string, id: string): Promise<Wallet> {
    const wallet = await findWallet(db, userId, id);
    if (!wallet) throw notFound();
    return wallet;
  }

  async function toDtoWithBalance(wallet: Wallet): Promise<WalletDto> {
    return toDto(wallet, walletBalance(await getLedgerAccountBalance(db, wallet.ledgerAccountId)));
  }

  return {
    async list(userId) {
      const rows = await listWallets(db, userId);
      const balances = await getLedgerAccountBalances(
        db,
        rows.map((wallet) => wallet.ledgerAccountId),
      );
      const dtos = rows.map((wallet) =>
        toDto(wallet, walletBalance(balances.get(wallet.ledgerAccountId) ?? 0n)),
      );
      const [first] = rows;
      const total = rows.reduce(
        (sum, wallet) => sum + walletBalance(balances.get(wallet.ledgerAccountId) ?? 0n),
        0n,
      );
      return { wallets: dtos, totalBalance: first ? toMoney(total, first.currency) : null };
    },

    async get(userId, id) {
      return toDtoWithBalance(await mustFind(userId, id));
    },

    async create(userId, input, context) {
      const currency = await currencyFor(userId);
      const created = await db.transaction(async (tx) => {
        const ledgerAccountId = await createLedgerAccount(tx, { userId, kind: 'wallet', currency });
        const wallet = await insertWallet(tx, {
          userId,
          currency,
          ledgerAccountId,
          name: input.name,
          category: input.category,
          targetMinor: input.targetMinor ?? null,
        });
        await audit(tx, 'wallet.created', { userId, context }, wallet.id, {
          category: wallet.category,
        });
        return wallet;
      });
      return toDto(created, 0n);
    },

    async update(userId, id, input, context) {
      await currencyFor(userId);
      const changes: Partial<WalletFields> = {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.category !== undefined && { category: input.category }),
        ...(input.targetMinor !== undefined && { targetMinor: input.targetMinor }),
      };
      const updated = await db.transaction(async (tx) => {
        const row = await updateWallet(tx, userId, id, changes);
        if (!row) throw notFound();
        await audit(tx, 'wallet.updated', { userId, context }, row.id, {
          fields: Object.keys(changes),
        });
        return row;
      });
      return toDtoWithBalance(updated);
    },

    async remove(userId, id, context) {
      await db.transaction(async (tx) => {
        // The lock waits for any split still paying into this wallet, so the check below sees
        // its money.
        const wallet = await findWalletForUpdate(tx, userId, id);
        if (!wallet) throw notFound();
        const balance = walletBalance(await getLedgerAccountBalance(tx, wallet.ledgerAccountId));
        if (balance !== 0n) {
          throw new AppError(
            'WALLET_NOT_EMPTY',
            409,
            'This wallet still holds money. Move it back to your salary account before removing the wallet.',
          );
        }
        await softDeleteWallet(tx, userId, id, new Date());
        await onRemoved(tx, wallet);
        await audit(tx, 'wallet.deleted', { userId, context }, wallet.id);
      });
    },

    async withdraw(userId, id, input, context) {
      await db.transaction(async (tx) => {
        await assertKycApproved(tx, userId);
        // Same lock order as a split (salary account, then wallet), so the two never deadlock.
        const salary = await findSalaryAccountForUpdate(tx, userId);
        if (salary?.status !== 'active') {
          throw new AppError(
            'SALARY_ACCOUNT_REQUIRED',
            409,
            'Get your salary account before moving money out of a wallet.',
          );
        }
        const wallet = await findWalletForUpdate(tx, userId, id);
        if (!wallet) throw notFound();
        if (wallet.currency !== salary.currency) {
          throw new Error(`Wallet in ${wallet.currency} for a ${salary.currency} salary account`);
        }
        const reference = `wallet_withdrawal:${wallet.id}:${input.idempotencyKey}`;
        const earlierId = await findLedgerTransactionId(tx, reference);
        if (earlierId) {
          // A retry is answered as done; the same key with another amount is a mistake.
          const earlier = await getLedgerTransaction(tx, earlierId);
          const moved = earlier.lines.find((line) => line.accountId === wallet.ledgerAccountId);
          if (moved?.amountMinor !== input.amountMinor) {
            throw new AppError(
              'CONFLICT',
              409,
              'This move was already made with another amount. Start a new move instead.',
            );
          }
          return;
        }

        const balance = walletBalance(await getLedgerAccountBalance(tx, wallet.ledgerAccountId));
        if (input.amountMinor > balance) {
          throw new AppError(
            'VALIDATION_ERROR',
            400,
            'This wallet does not hold that much. Enter a smaller amount.',
            { amountMinor: `At most ${balance.toString()} kobo is available.` },
          );
        }
        await insertLedgerPosting(
          tx,
          internalTransferPosting({
            reference,
            kind: 'wallet_withdrawal',
            currency: wallet.currency,
            amountMinor: input.amountMinor,
            from: wallet.ledgerAccountId,
            to: salary.ledgerAccountId,
            description: `Moved from ${wallet.name} to salary account`,
          }),
        );
        await audit(tx, 'wallet.withdrawn', { userId, context }, wallet.id, {
          amountMinor: input.amountMinor.toString(),
          currency: wallet.currency,
        });
      });
      return toDtoWithBalance(await mustFind(userId, id));
    },
  };
}

/** Money held for the user is a credit (negative) on the wallet's ledger account. */
function walletBalance(ledgerBalance: bigint): bigint {
  return -ledgerBalance;
}

function toDto(wallet: Wallet, balance: bigint): WalletDto {
  const { targetMinor, currency } = wallet;
  return {
    id: wallet.id,
    name: wallet.name,
    category: wallet.category,
    balance: toMoney(balance, currency),
    target: targetMinor === null ? null : toMoney(targetMinor, currency),
    targetProgressBps: targetMinor === null ? null : progressBps(balance, targetMinor),
    createdAt: wallet.createdAt.toISOString(),
    updatedAt: wallet.updatedAt.toISOString(),
  };
}

function progressBps(balance: bigint, target: bigint): number {
  if (balance <= 0n) return 0;
  const bps = (balance * 10_000n) / target;
  return Number(bps > 10_000n ? 10_000n : bps);
}

function notFound(): AppError {
  return new AppError('NOT_FOUND', 404, 'This wallet does not exist.');
}
