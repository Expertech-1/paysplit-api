import { transferReservationPosting } from '../../core/ledger/beneficiary-transfer.js';
import { internalTransferPosting } from '../../core/ledger/internal-transfer.js';
import { payCycleOf } from '../../core/split-engine/pay-cycle.js';
import { planSplit, type PlanRule, type SplitPlan } from '../../core/split-engine/plan.js';
import { executionStatus } from '../../core/split-engine/status.js';
import type { Database, Executor } from '../../db/client.js';
import type { SalaryAccount, SplitExecution } from '../../db/schema/index.js';
import type { RequestContext } from '../../http/request-context.js';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { recordAuditEvent } from '../audit/audit.repository.js';
import { assertKycApproved } from '../kyc/kyc.service.js';
import { findKycVerification } from '../kyc/kyc.repository.js';
import {
  findOrCreatePlatformAccount,
  getLedgerAccountBalance,
  insertLedgerPosting,
} from '../ledger/ledger.repository.js';
import { enqueueOutboxMessage } from '../outbox/outbox.repository.js';
import {
  findSalaryAccount,
  findSalaryAccountForUpdate,
  findSalaryReceiptById,
} from '../salary-accounts/salary-accounts.repository.js';
import {
  claimSalaryReceipt,
  claimUnsplitSalaryReceipts,
  findAutomaticExecution,
  findExecution,
  findExecutionByIdempotencyKey,
  insertSplitAllocation,
  insertSplitExecution,
  insertTransfer,
  listAllocations,
  listExecutions,
  findRunnableRules,
  type RunnableRule,
} from './splits.repository.js';
import type {
  SplitExecutionDto,
  SplitExecutionSummaryDto,
  SplitPreviewDto,
} from './splits.schemas.js';
import { toExecutionDto, toExecutionSummaries } from './splits.dto.js';
import { TRANSFER_INITIATE_TOPIC } from './transfers.service.js';

/** Outbox topic: split a salary payment once it is recorded. Payload { salaryReceiptId }. */
export const SPLIT_AUTOMATIC_TOPIC = 'split.run_automatic';

/** Queues the automatic split inside the transaction that records the pay-in. */
export function enqueueAutomaticSplit(tx: Executor, salaryReceiptId: string): Promise<void> {
  return enqueueOutboxMessage(tx, SPLIT_AUTOMATIC_TOPIC, { salaryReceiptId });
}

const SYSTEM_CONTEXT: RequestContext = { ip: null, userAgent: null };

export interface SplitsService {
  /**
   * Outbox handler: the automatic split of one pay-in (FR-18), or of an admin test pay-in
   * (FR-32) with the same rules and logic. Says what it did.
   */
  runAutomatic(salaryReceiptId: string): Promise<string>;
  /** What Run Now would do with the unallocated salary right now. Moves nothing. */
  preview(userId: string): Promise<SplitPreviewDto>;
  /** Run Now: splits the unallocated salary once per idempotency key. */
  runNow(
    userId: string,
    idempotencyKey: string,
    context: RequestContext,
  ): Promise<{ created: boolean; execution: SplitExecutionDto }>;
  list(userId: string, limit: number): Promise<SplitExecutionSummaryDto[]>;
  get(userId: string, id: string): Promise<SplitExecutionDto>;
}

/**
 * Runs the user's active rules against their salary (FR-18/19). Every run holds the salary
 * account lock, so pay-ins, splits and wallet moves for one user happen one at a time and the
 * same money can never be allocated twice.
 */
export function createSplitsService(deps: { db: Database; logger: Logger }): SplitsService {
  const { db, logger } = deps;

  /** Salary owed to the user is a credit (negative) on their salary ledger account. */
  async function unallocatedSalary(tx: Executor, account: SalaryAccount): Promise<bigint> {
    return -(await getLedgerAccountBalance(tx, account.ledgerAccountId));
  }

  async function present(execution: SplitExecution): Promise<SplitExecutionDto> {
    return toExecutionDto(execution, await listAllocations(db, [execution.id]));
  }

  /** Writes the execution, its allocations, their ledger postings and queued transfers. */
  async function execute(
    tx: Executor,
    run: {
      /** Locked by the caller. */
      salary: SalaryAccount;
      /** The request for Run Now; the system for automatic runs. */
      context: RequestContext;
      rules: RunnableRule[];
      plan: SplitPlan;
      execution: Omit<SplitExecution, 'id' | 'createdAt' | 'updatedAt' | 'completedAt' | 'status'>;
    },
  ): Promise<SplitExecution | undefined> {
    const { salary, rules, plan } = run;
    const statuses = plan.allocations.map((planned) => {
      if (planned.outcome.type === 'skip') return 'skipped' as const;
      return ruleById(rules, planned.ruleId).destination.type === 'wallet'
        ? ('successful' as const)
        : ('pending' as const);
    });
    const status = executionStatus(statuses);
    const execution = await insertSplitExecution(tx, {
      ...run.execution,
      status,
      completedAt: status === 'pending' ? null : new Date(),
    });
    if (!execution) return undefined;

    const clearing = await findOrCreatePlatformAccount(tx, 'beneficiary_clearing', salary.currency);
    for (const planned of plan.allocations) {
      const { rule, destination } = ruleById(rules, planned.ruleId);
      const allocate = planned.outcome.type === 'allocate';
      const reference = `split:${execution.id}:${rule.id}`;
      let ledgerTransactionId: string | null = null;
      if (allocate && destination.type === 'wallet') {
        ledgerTransactionId = await insertLedgerPosting(
          tx,
          internalTransferPosting({
            reference,
            kind: 'wallet_allocation',
            currency: salary.currency,
            amountMinor: planned.requestedMinor,
            from: salary.ledgerAccountId,
            to: destination.wallet.ledgerAccountId,
            description: `${rule.name} to ${destination.wallet.name}`,
          }),
        );
      } else if (allocate && destination.type === 'beneficiary') {
        ledgerTransactionId = await insertLedgerPosting(
          tx,
          transferReservationPosting({
            reference,
            currency: salary.currency,
            amountMinor: planned.requestedMinor,
            accounts: { salary: salary.ledgerAccountId, clearing },
            description: `${rule.name} to ${destination.beneficiary.name}`,
          }),
        );
      }
      const allocation = await insertSplitAllocation(tx, {
        executionId: execution.id,
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        method: rule.method,
        basisPoints: rule.basisPoints,
        destinationType: destination.type,
        walletId: destination.type === 'wallet' ? destination.wallet.id : null,
        beneficiaryId: destination.type === 'beneficiary' ? destination.beneficiary.id : null,
        destinationName:
          destination.type === 'wallet' ? destination.wallet.name : destination.beneficiary.name,
        currency: salary.currency,
        requestedMinor: planned.requestedMinor,
        allocatedMinor: allocate ? planned.requestedMinor : 0n,
        availableMinor: planned.availableMinor,
        status: !allocate ? 'skipped' : destination.type === 'wallet' ? 'successful' : 'pending',
        skipReason: planned.outcome.type === 'skip' ? planned.outcome.reason : null,
        ledgerTransactionId,
      });
      if (allocate && destination.type === 'beneficiary') {
        const { beneficiary } = destination;
        const transfer = await insertTransfer(tx, {
          userId: execution.userId,
          allocationId: allocation.id,
          beneficiaryId: beneficiary.id,
          provider: salary.provider,
          amountMinor: planned.requestedMinor,
          currency: salary.currency,
          bankCode: beneficiary.bankCode,
          bankName: beneficiary.bankName,
          accountNumber: beneficiary.accountNumber,
          accountName: beneficiary.accountName,
          narration: (beneficiary.narration ?? `PaySplit ${rule.name}`).slice(0, 100),
        });
        await enqueueOutboxMessage(tx, TRANSFER_INITIATE_TOPIC, { transferId: transfer.id });
      }
    }
    await recordAuditEvent(tx, {
      action: 'split.executed',
      actorUserId: execution.trigger === 'manual' ? execution.userId : null,
      context: run.context,
      subjectType: 'split_execution',
      subjectId: execution.id,
      metadata: {
        userId: execution.userId,
        trigger: execution.trigger,
        payCycle: execution.payCycle,
        status,
        availableMinor: execution.availableMinor.toString(),
        allocatedMinor: plan.allocatedMinor.toString(),
      },
    });
    return execution;
  }
  async function lockActiveSalaryAccount(tx: Executor, userId: string): Promise<SalaryAccount> {
    const account = await findSalaryAccountForUpdate(tx, userId);
    if (account?.status !== 'active') {
      throw new AppError(
        'SALARY_ACCOUNT_REQUIRED',
        409,
        'Get your salary account first. Your split runs on salary paid into it.',
      );
    }
    return account;
  }

  return {
    async runAutomatic(salaryReceiptId) {
      const receipt = await findSalaryReceiptById(db, salaryReceiptId);
      if (!receipt) throw new Error(`Salary receipt ${salaryReceiptId} does not exist`);
      const outcome = await db.transaction(async (tx) => {
        const salary = await findSalaryAccountForUpdate(tx, receipt.userId);
        if (salary?.status !== 'active') return 'no active salary account';
        const kyc = await findKycVerification(tx, receipt.userId);
        if (kyc?.status !== 'approved') return 'kyc not approved';
        const payCycle = payCycleOf(receipt.paidAt);
        // A test pay-in is split on its own and never counts as the pay cycle's split.
        const trigger = receipt.origin === 'admin_test' ? 'admin_test' : 'automatic';
        if (
          trigger === 'automatic' &&
          (await findAutomaticExecution(tx, receipt.userId, payCycle))
        ) {
          return 'pay cycle already split';
        }
        // Claimed under the lock: a Run Now that took this pay-in's money got here first.
        if (!(await claimSalaryReceipt(tx, receipt.userId, receipt.id))) {
          return 'already split by Run Now';
        }
        const balance = await unallocatedSalary(tx, salary);
        const available = balance < receipt.amountMinor ? balance : receipt.amountMinor;
        if (available <= 0n) return 'nothing to split';
        const rules = await findRunnableRules(tx, receipt.userId, { lock: true });
        if (rules.length === 0) return 'no active rules';

        const plan = planSplit({
          baseMinor: receipt.amountMinor,
          availableMinor: available,
          rules: rules.map(toPlanRule),
        });
        const execution = await execute(tx, {
          salary,
          context: SYSTEM_CONTEXT,
          rules,
          plan,
          execution: {
            userId: receipt.userId,
            trigger,
            payCycle,
            salaryReceiptId: receipt.id,
            idempotencyKey: null,
            currency: salary.currency,
            baseMinor: receipt.amountMinor,
            availableMinor: available,
          },
        });
        return execution ? `split ${execution.id} ${execution.status}` : 'already split';
      });
      logger.info({ salaryReceiptId, outcome }, 'Automatic split');
      return outcome;
    },

    async preview(userId) {
      const kyc = await findKycVerification(db, userId);
      const salary = await findSalaryAccount(db, userId);
      const empty = { allocations: [], allocated: null, remaining: null };
      if (kyc?.status !== 'approved') {
        return { available: null, blockedReason: 'kyc_required', ...empty };
      }
      if (salary?.status !== 'active') {
        return { available: null, blockedReason: 'salary_account_required', ...empty };
      }
      // A short read; the run itself checks everything again under the salary account lock.
      const [available, rules] = await db.transaction(async (tx) => [
        await unallocatedSalary(tx, salary),
        await findRunnableRules(tx, userId, { lock: false }),
      ]);
      const money = (amountMinor: bigint) => ({
        amountMinor: amountMinor.toString(),
        currency: salary.currency,
      });
      if (rules.length === 0 || available <= 0n) {
        return {
          available: money(available > 0n ? available : 0n),
          blockedReason: rules.length === 0 ? 'no_active_rules' : 'nothing_to_split',
          ...empty,
        };
      }
      const plan = planSplit({
        baseMinor: available,
        availableMinor: available,
        rules: rules.map(toPlanRule),
      });
      return {
        available: money(available),
        blockedReason: null,
        allocations: plan.allocations.map((planned) => {
          const { rule, destination } = ruleById(rules, planned.ruleId);
          return {
            ruleId: rule.id,
            ruleName: rule.name,
            priority: rule.priority,
            destination:
              destination.type === 'wallet'
                ? { type: 'wallet', id: destination.wallet.id, name: destination.wallet.name }
                : {
                    type: 'beneficiary',
                    id: destination.beneficiary.id,
                    name: destination.beneficiary.name,
                  },
            requested: money(planned.requestedMinor),
            outcome: planned.outcome.type,
            skipReason: planned.outcome.type === 'skip' ? planned.outcome.reason : null,
          };
        }),
        allocated: money(plan.allocatedMinor),
        remaining: money(plan.remainingMinor),
      };
    },

    async runNow(userId, idempotencyKey, context) {
      const result = await db.transaction(async (tx) => {
        await assertKycApproved(tx, userId);
        const salary = await lockActiveSalaryAccount(tx, userId);
        const previous = await findExecutionByIdempotencyKey(tx, userId, idempotencyKey);
        if (previous) return { created: false, execution: previous };

        const available = await unallocatedSalary(tx, salary);
        if (available <= 0n) {
          throw new AppError(
            'NOTHING_TO_SPLIT',
            409,
            'There is no unallocated salary to split. Run Now works on salary that has arrived and not been split.',
          );
        }
        const rules = await findRunnableRules(tx, userId, { lock: true });
        if (rules.length === 0) {
          throw new AppError(
            'NO_ACTIVE_RULES',
            409,
            'You have no active split rules. Activate a rule, then run the split.',
          );
        }
        // Their money is in this run: a late automatic job for any of them must not split it again.
        await claimUnsplitSalaryReceipts(tx, userId);
        const plan = planSplit({
          baseMinor: available,
          availableMinor: available,
          rules: rules.map(toPlanRule),
        });
        const execution = await execute(tx, {
          salary,
          context,
          rules,
          plan,
          execution: {
            userId,
            trigger: 'manual',
            payCycle: payCycleOf(new Date()),
            salaryReceiptId: null,
            idempotencyKey,
            currency: salary.currency,
            baseMinor: available,
            availableMinor: available,
          },
        });
        if (!execution) throw new Error('Run Now execution was not inserted');
        return { created: true, execution };
      });
      return { created: result.created, execution: await present(result.execution) };
    },

    async list(userId, limit) {
      const executions = await listExecutions(db, userId, limit);
      const allocations = await listAllocations(
        db,
        executions.map((execution) => execution.id),
      );
      return toExecutionSummaries(executions, allocations);
    },

    async get(userId, id) {
      const execution = await findExecution(db, userId, id);
      if (!execution) throw new AppError('NOT_FOUND', 404, 'This split does not exist.');
      return present(execution);
    },
  };
}

function toPlanRule({ rule }: RunnableRule): PlanRule {
  return {
    id: rule.id,
    priority: rule.priority,
    createdAt: rule.createdAt,
    allocation:
      rule.method === 'fixed'
        ? { method: 'fixed', amountMinor: rule.amountMinor ?? 0n }
        : { method: 'percentage', basisPoints: rule.basisPoints ?? 0 },
  };
}

function ruleById(rules: readonly RunnableRule[], id: string): RunnableRule {
  const found = rules.find((runnable) => runnable.rule.id === id);
  if (!found) throw new Error(`Planned rule ${id} is not runnable`);
  return found;
}
