import type { Database, Executor } from '../../db/client.js';
import { isUniqueViolation } from '../../db/errors.js';
import type { Beneficiary } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError, emailNotVerified, unauthenticated } from '../../lib/errors.js';
import { recordAuditEvent, type AuditAction } from '../audit/audit.repository.js';
import type { BanksService } from '../banks/banks.service.js';
import { findUserById } from '../users/users.repository.js';
import {
  findBeneficiary,
  insertBeneficiary,
  listBeneficiaries,
  softDeleteBeneficiary,
  updateBeneficiary,
  type BeneficiaryFields,
} from './beneficiaries.repository.js';
import type {
  BeneficiaryDto,
  CreateBeneficiaryInput,
  UpdateBeneficiaryInput,
} from './beneficiaries.schemas.js';

export interface BeneficiariesService {
  list(userId: string): Promise<BeneficiaryDto[]>;
  get(userId: string, id: string): Promise<BeneficiaryDto>;
  create(
    userId: string,
    input: CreateBeneficiaryInput,
    context: RequestContext,
  ): Promise<BeneficiaryDto>;
  update(
    userId: string,
    id: string,
    input: UpdateBeneficiaryInput,
    context: RequestContext,
  ): Promise<BeneficiaryDto>;
  remove(userId: string, id: string, context: RequestContext): Promise<void>;
}

const UNIQUE_ACCOUNT = 'beneficiaries_user_account_key';

/**
 * FR-12/13. Saving a beneficiary moves no money, so it needs a verified email but not KYC
 * (FR-06). Bank details are always checked with the bank before they are saved.
 */
export function createBeneficiariesService(deps: {
  db: Database;
  banksService: BanksService;
  /** Removes the beneficiary's split rule in the same transaction as the beneficiary. */
  onRemoved: (tx: Executor, beneficiary: Beneficiary) => Promise<void>;
}): BeneficiariesService {
  const { db, banksService, onRemoved } = deps;

  async function assertEmailVerified(userId: string): Promise<void> {
    const user = await findUserById(db, userId);
    if (!user) throw unauthenticated();
    if (!user.emailVerifiedAt) throw emailNotVerified();
  }

  /** Audits a change with the bank and last four digits only, never the full number. */
  async function audit(
    tx: Executor,
    action: AuditAction,
    actor: { userId: string; context: RequestContext },
    beneficiary: Pick<Beneficiary, 'id' | 'bankCode' | 'accountNumber'>,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await recordAuditEvent(tx, {
      action,
      actorUserId: actor.userId,
      context: actor.context,
      subjectType: 'beneficiary',
      subjectId: beneficiary.id,
      metadata: {
        ...metadata,
        bankCode: beneficiary.bankCode,
        accountLast4: beneficiary.accountNumber.slice(-4),
      },
    });
  }

  async function mustFind(userId: string, id: string): Promise<Beneficiary> {
    const beneficiary = await findBeneficiary(db, userId, id);
    if (!beneficiary) throw notFound();
    return beneficiary;
  }

  return {
    async list(userId) {
      return (await listBeneficiaries(db, userId)).map(toDto);
    },

    async get(userId, id) {
      return toDto(await mustFind(userId, id));
    },

    async create(userId, input, context) {
      await assertEmailVerified(userId);
      // The bank lookup runs before any transaction: no lock waits on the network.
      const account = await banksService.resolve(input.bankCode, input.accountNumber);
      const fields: BeneficiaryFields = {
        name: input.name,
        category: input.category,
        bankCode: account.bankCode,
        bankName: account.bankName,
        accountNumber: input.accountNumber,
        accountName: account.accountName,
        narration: input.narration ?? null,
      };
      const created = await db.transaction(async (tx) => {
        const row = await insertBeneficiary(tx, { userId, ...fields });
        if (row) await audit(tx, 'beneficiary.created', { userId, context }, row);
        return row;
      });
      if (!created) throw alreadySaved();
      return toDto(created);
    },

    async update(userId, id, input, context) {
      await assertEmailVerified(userId);
      const current = await mustFind(userId, id);
      const changes: Partial<BeneficiaryFields> = {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.category !== undefined && { category: input.category }),
        ...(input.narration !== undefined && { narration: input.narration }),
      };
      const bankCode = input.bankCode ?? current.bankCode;
      const accountNumber = input.accountNumber ?? current.accountNumber;
      const accountChanged =
        bankCode !== current.bankCode || accountNumber !== current.accountNumber;
      if (accountChanged) {
        // FR-12: a new bank or account number is checked with the bank again.
        const account = await banksService.resolve(bankCode, accountNumber);
        Object.assign(changes, {
          bankCode: account.bankCode,
          bankName: account.bankName,
          accountNumber,
          accountName: account.accountName,
        });
      }
      if (Object.keys(changes).length === 0) return toDto(current);

      try {
        const updated = await db.transaction(async (tx) => {
          const row = await updateBeneficiary(tx, userId, id, changes);
          if (!row) throw notFound();
          await audit(tx, 'beneficiary.updated', { userId, context }, row, {
            fields: Object.keys(changes),
          });
          return row;
        });
        return toDto(updated);
      } catch (error) {
        if (isUniqueViolation(error, UNIQUE_ACCOUNT)) throw alreadySaved();
        throw error;
      }
    },

    async remove(userId, id, context) {
      const beneficiary = await mustFind(userId, id);
      await db.transaction(async (tx) => {
        if (!(await softDeleteBeneficiary(tx, userId, id, new Date()))) throw notFound();
        await onRemoved(tx, beneficiary);
        await audit(tx, 'beneficiary.deleted', { userId, context }, beneficiary);
      });
    },
  };
}

function toDto(beneficiary: Beneficiary): BeneficiaryDto {
  return {
    id: beneficiary.id,
    name: beneficiary.name,
    category: beneficiary.category,
    bankCode: beneficiary.bankCode,
    bankName: beneficiary.bankName,
    accountNumber: beneficiary.accountNumber,
    accountName: beneficiary.accountName,
    narration: beneficiary.narration,
    createdAt: beneficiary.createdAt.toISOString(),
    updatedAt: beneficiary.updatedAt.toISOString(),
  };
}

function notFound(): AppError {
  return new AppError('NOT_FOUND', 404, 'This beneficiary does not exist.');
}

function alreadySaved(): AppError {
  return new AppError(
    'BENEFICIARY_EXISTS',
    409,
    'You have already saved this bank account as a beneficiary.',
    { accountNumber: 'Already saved as a beneficiary.' },
  );
}
