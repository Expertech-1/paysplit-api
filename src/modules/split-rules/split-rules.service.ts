import type { Database, Executor } from '../../db/client.js';
import type { SplitRule, SplitRuleStatus } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError, emailNotVerified, unauthenticated } from '../../lib/errors.js';
import { toMoney } from '../../openapi/common.js';
import { recordAuditEvent, type AuditAction } from '../audit/audit.repository.js';
import { findBeneficiaryForUpdate } from '../beneficiaries/beneficiaries.repository.js';
import { assertKycApproved } from '../kyc/kyc.service.js';
import { findKycVerification } from '../kyc/kyc.repository.js';
import { findSalaryAccount } from '../salary-accounts/salary-accounts.repository.js';
import { COUNTRIES, isCountryCode } from '../users/countries.js';
import { findUserById } from '../users/users.repository.js';
import { findWalletForUpdate } from '../wallets/wallets.repository.js';
import {
  findSplitRule,
  insertSplitRule,
  listSplitRules,
  softDeleteSplitRule,
  softDeleteSplitRuleOfDestination,
  updateSplitRule,
  updateSplitRuleStatus,
  type SplitRuleFields,
  type SplitRuleWithDestination,
} from './split-rules.repository.js';
import type {
  AllocationInput,
  CreateSplitRuleInput,
  SplitRuleBlockedReason,
  SplitRuleDto,
  UpdateSplitRuleInput,
} from './split-rules.schemas.js';

export interface SplitRulesService {
  list(userId: string, status?: SplitRuleStatus): Promise<SplitRuleDto[]>;
  get(userId: string, id: string): Promise<SplitRuleDto>;
  /** Saves a draft: moves no money, so KYC is not needed (FR-06, FR-16). */
  create(
    userId: string,
    input: CreateSplitRuleInput,
    context: RequestContext,
  ): Promise<SplitRuleDto>;
  update(
    userId: string,
    id: string,
    input: UpdateSplitRuleInput,
    context: RequestContext,
  ): Promise<SplitRuleDto>;
  /** Draft or paused → active. KYC approved only (FR-06). */
  activate(userId: string, id: string, context: RequestContext): Promise<SplitRuleDto>;
  /** Active → paused: no future executions use it (FR-17). */
  pause(userId: string, id: string, context: RequestContext): Promise<SplitRuleDto>;
  /** Execution history keeps pointing at the removed rule. */
  remove(userId: string, id: string, context: RequestContext): Promise<void>;
}

/** FR-14 to FR-17: one rule per wallet or beneficiary, fixed kobo or basis points. */
export function createSplitRulesService(deps: { db: Database }): SplitRulesService {
  const { db } = deps;

  async function currencyFor(userId: string): Promise<string> {
    const user = await findUserById(db, userId);
    if (!user) throw unauthenticated();
    if (!user.emailVerifiedAt) throw emailNotVerified();
    if (!isCountryCode(user.country)) {
      throw new AppError(
        'PROFILE_INCOMPLETE',
        409,
        'Set your country in your profile before creating a split rule.',
      );
    }
    return COUNTRIES[user.country].currency;
  }

  /** FR-17: a rule that cannot move money is not shown as working. */
  async function blockedReason(userId: string): Promise<SplitRuleBlockedReason> {
    const kyc = await findKycVerification(db, userId);
    if (kyc?.status !== 'approved') return 'kyc_required';
    const account = await findSalaryAccount(db, userId);
    return account?.status === 'active' ? null : 'salary_account_required';
  }

  async function mustFind(userId: string, id: string): Promise<SplitRuleWithDestination> {
    const found = await findSplitRule(db, userId, id);
    if (!found) throw notFound();
    return found;
  }

  async function present(userId: string, id: string): Promise<SplitRuleDto> {
    return toDto(await mustFind(userId, id), await blockedReason(userId));
  }

  async function audit(
    tx: Executor,
    action: AuditAction,
    actor: { userId: string; context: RequestContext },
    rule: SplitRule,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await recordAuditEvent(tx, {
      action,
      actorUserId: actor.userId,
      context: actor.context,
      subjectType: 'split_rule',
      subjectId: rule.id,
      metadata: { ...metadata, status: rule.status, ...allocationMetadata(rule) },
    });
  }

  /** Locks the destination so it cannot be removed while the rule is saved. */
  async function lockDestination(
    tx: Executor,
    userId: string,
    input: Pick<CreateSplitRuleInput, 'destinationType' | 'destinationId'>,
    currency: string,
  ): Promise<void> {
    if (input.destinationType === 'wallet') {
      const wallet = await findWalletForUpdate(tx, userId, input.destinationId);
      if (!wallet) throw destinationNotFound();
      if (wallet.currency !== currency) throw new Error('Wallet currency differs from the rule');
      return;
    }
    if (!(await findBeneficiaryForUpdate(tx, userId, input.destinationId))) {
      throw destinationNotFound();
    }
  }

  /** The status check is part of the update, so a concurrent change can never be skipped. */
  async function changeStatus(
    actor: { userId: string; context: RequestContext },
    id: string,
    move: { from: readonly SplitRuleStatus[]; to: SplitRuleStatus },
    action: AuditAction,
  ): Promise<SplitRuleDto> {
    const { userId } = actor;
    await db.transaction(async (tx) => {
      const rule = await updateSplitRuleStatus(tx, userId, id, move);
      if (!rule) {
        await mustFind(userId, id);
        throw new AppError('CONFLICT', 409, 'Only an active rule can be paused.');
      }
      await audit(tx, action, actor, rule);
    });
    return present(userId, id);
  }

  return {
    async list(userId, status) {
      const [rules, reason] = await Promise.all([
        listSplitRules(db, userId, status),
        blockedReason(userId),
      ]);
      return rules.map((rule) => toDto(rule, reason));
    },

    get: present,

    async create(userId, input, context) {
      const currency = await currencyFor(userId);
      const id = await db.transaction(async (tx) => {
        await lockDestination(tx, userId, input, currency);
        const rule = await insertSplitRule(tx, {
          userId,
          currency,
          destinationType: input.destinationType,
          walletId: input.destinationType === 'wallet' ? input.destinationId : null,
          beneficiaryId: input.destinationType === 'beneficiary' ? input.destinationId : null,
          name: input.name,
          priority: input.priority,
          ...allocationFields(input.allocation),
        });
        if (!rule) throw ruleExists();
        await audit(tx, 'split_rule.created', { userId, context }, rule);
        return rule.id;
      });
      return present(userId, id);
    },

    async update(userId, id, input, context) {
      await currencyFor(userId);
      const changes: Partial<SplitRuleFields> = {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.priority !== undefined && { priority: input.priority }),
        ...(input.allocation !== undefined && allocationFields(input.allocation)),
      };
      await db.transaction(async (tx) => {
        const rule = await updateSplitRule(tx, userId, id, changes);
        if (!rule) throw notFound();
        await audit(tx, 'split_rule.updated', { userId, context }, rule, {
          fields: Object.keys(input),
        });
      });
      return present(userId, id);
    },

    async activate(userId, id, context) {
      await assertKycApproved(db, userId);
      return changeStatus(
        { userId, context },
        id,
        { from: ['draft', 'paused', 'active'], to: 'active' },
        'split_rule.activated',
      );
    },

    async pause(userId, id, context) {
      return changeStatus(
        { userId, context },
        id,
        { from: ['active', 'paused'], to: 'paused' },
        'split_rule.paused',
      );
    },

    async remove(userId, id, context) {
      await db.transaction(async (tx) => {
        const rule = await softDeleteSplitRule(tx, userId, id, new Date());
        if (!rule) throw notFound();
        await audit(tx, 'split_rule.deleted', { userId, context }, rule);
      });
    },
  };
}

/** Removes a wallet's or beneficiary's rule inside the transaction that removes it. */
export async function removeSplitRuleOfDestination(
  tx: Executor,
  destination: { walletId: string } | { beneficiaryId: string },
): Promise<void> {
  const rule = await softDeleteSplitRuleOfDestination(tx, destination, new Date());
  if (!rule) return;
  await recordAuditEvent(tx, {
    action: 'split_rule.deleted',
    actorUserId: rule.userId,
    context: { ip: null, userAgent: null },
    subjectType: 'split_rule',
    subjectId: rule.id,
    metadata: { reason: 'destination removed' },
  });
}

function allocationFields(
  allocation: AllocationInput,
): Pick<SplitRule, 'method' | 'amountMinor' | 'basisPoints'> {
  return allocation.method === 'fixed'
    ? { method: 'fixed', amountMinor: allocation.amountMinor, basisPoints: null }
    : { method: 'percentage', amountMinor: null, basisPoints: allocation.basisPoints };
}

function allocationMetadata(rule: SplitRule): Record<string, unknown> {
  return rule.method === 'fixed'
    ? { method: rule.method, amountMinor: rule.amountMinor?.toString() }
    : { method: rule.method, basisPoints: rule.basisPoints };
}

function toDto(
  { rule, destinationName, destinationCategory }: SplitRuleWithDestination,
  blockedReason: SplitRuleBlockedReason,
): SplitRuleDto {
  const destinationId = rule.walletId ?? rule.beneficiaryId;
  if (!destinationId) throw new Error(`Split rule ${rule.id} has no destination`);
  return {
    id: rule.id,
    name: rule.name,
    status: rule.status,
    destination: {
      type: rule.destinationType,
      id: destinationId,
      name: destinationName,
      category: destinationCategory,
    },
    allocation:
      rule.method === 'fixed'
        ? { method: 'fixed', amount: toMoney(rule.amountMinor ?? 0n, rule.currency) }
        : { method: 'percentage', basisPoints: rule.basisPoints ?? 0 },
    priority: rule.priority,
    blockedReason,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  };
}

function notFound(): AppError {
  return new AppError('NOT_FOUND', 404, 'This split rule does not exist.');
}

function destinationNotFound(): AppError {
  return new AppError('NOT_FOUND', 404, 'Choose one of your wallets or beneficiaries.', {
    destinationId: 'This destination does not exist.',
  });
}

function ruleExists(): AppError {
  return new AppError(
    'SPLIT_RULE_EXISTS',
    409,
    'This destination already has a split rule. Change that rule instead.',
    { destinationId: 'Already has a split rule.' },
  );
}
