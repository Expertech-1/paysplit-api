import type { SplitAllocation, SplitExecution, Transfer } from '../../db/schema/index.js';
import { toMoney } from '../../openapi/common.js';
import type {
  SplitAllocationResultDto,
  SplitExecutionDto,
  SplitExecutionSummaryDto,
} from './splits.schemas.js';

type AllocationRow = { allocation: SplitAllocation; transfer: Transfer | null };

export function toExecutionDto(
  execution: SplitExecution,
  rows: readonly AllocationRow[],
): SplitExecutionDto {
  return { ...toSummary(execution, rows), allocations: rows.map(toAllocationDto) };
}

export function toExecutionSummaries(
  executions: readonly SplitExecution[],
  rows: readonly AllocationRow[],
): SplitExecutionSummaryDto[] {
  return executions.map((execution) =>
    toSummary(
      execution,
      rows.filter((row) => row.allocation.executionId === execution.id),
    ),
  );
}

/** FR-20 totals, from the allocations' current state. */
function toSummary(
  execution: SplitExecution,
  rows: readonly AllocationRow[],
): SplitExecutionSummaryDto {
  const sum = (match: (allocation: SplitAllocation) => boolean) =>
    rows
      .map((row) => row.allocation)
      .filter(match)
      .reduce((total, allocation) => total + allocation.allocatedMinor, 0n);
  const toWallets = sum((a) => a.destinationType === 'wallet' && a.status === 'successful');
  const toBeneficiaries = sum(
    (a) => a.destinationType === 'beneficiary' && a.status === 'successful',
  );
  const pending = sum((a) => a.status === 'pending');
  const remaining = execution.availableMinor - toWallets - toBeneficiaries - pending;
  const money = (amountMinor: bigint) => toMoney(amountMinor, execution.currency);
  return {
    id: execution.id,
    trigger: execution.trigger,
    payCycle: execution.payCycle,
    status: execution.status,
    salary: money(
      execution.trigger === 'automatic' ? execution.baseMinor : execution.availableMinor,
    ),
    totals: {
      toWallets: money(toWallets),
      toBeneficiaries: money(toBeneficiaries),
      pending: money(pending),
      remaining: money(remaining),
    },
    createdAt: execution.createdAt.toISOString(),
    completedAt: execution.completedAt?.toISOString() ?? null,
  };
}

function toAllocationDto({ allocation, transfer }: AllocationRow): SplitAllocationResultDto {
  const money = (amountMinor: bigint) => toMoney(amountMinor, allocation.currency);
  const destinationId = allocation.walletId ?? allocation.beneficiaryId;
  if (!destinationId) throw new Error(`Split allocation ${allocation.id} has no destination`);
  return {
    id: allocation.id,
    ruleId: allocation.ruleId,
    ruleName: allocation.ruleName,
    priority: allocation.priority,
    method: allocation.method,
    basisPoints: allocation.basisPoints,
    destination: {
      type: allocation.destinationType,
      id: destinationId,
      name: allocation.destinationName,
    },
    requested: money(allocation.requestedMinor),
    allocated: money(allocation.allocatedMinor),
    availableAtTurn: money(allocation.availableMinor),
    status: allocation.status,
    skipReason: toSkipReason(allocation.skipReason),
    transfer: transfer && {
      status: transfer.status,
      reference: transfer.id,
      providerReference: transfer.providerTransferCode,
      bankName: transfer.bankName,
      accountNumberLast4: transfer.accountNumber.slice(-4),
      accountName: transfer.accountName,
      fee: transfer.feeMinor === null ? null : money(transfer.feeMinor),
      failureReason: transfer.failureReason,
      completedAt: transfer.completedAt?.toISOString() ?? null,
    },
  };
}

function toSkipReason(reason: string | null): SplitAllocationResultDto['skipReason'] {
  if (reason === null) return null;
  if (reason === 'insufficient_funds' || reason === 'rounds_to_zero') return reason;
  throw new Error(`Unknown skip reason ${reason}`);
}
