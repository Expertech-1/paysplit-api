/** How a rule asks for money: a fixed amount, or basis points of the salary base. */
export type RuleAllocation =
  { method: 'fixed'; amountMinor: bigint } | { method: 'percentage'; basisPoints: number };

export interface PlanRule {
  id: string;
  priority: number;
  createdAt: Date;
  allocation: RuleAllocation;
}

export type SkipReason = 'insufficient_funds' | 'rounds_to_zero';

export interface PlannedAllocation {
  ruleId: string;
  requestedMinor: bigint;
  /** Funds left when the rule's turn came. */
  availableMinor: bigint;
  outcome: { type: 'allocate' } | { type: 'skip'; reason: SkipReason };
}

export interface SplitPlan {
  allocations: PlannedAllocation[];
  allocatedMinor: bigint;
  remainingMinor: bigint;
}

const BASIS_POINTS_PER_WHOLE = 10_000n;

/** FR-15: rules run by priority (1 first), then the earlier rule, then id. */
export function executionOrder<T extends Pick<PlanRule, 'id' | 'priority' | 'createdAt'>>(
  rules: readonly T[],
): T[] {
  return [...rules].sort(
    (a, b) =>
      a.priority - b.priority ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** Percentages are taken from the base and round down to whole minor units. */
export function requestedAmount(allocation: RuleAllocation, baseMinor: bigint): bigint {
  if (allocation.method === 'fixed') return allocation.amountMinor;
  return (baseMinor * BigInt(allocation.basisPoints)) / BASIS_POINTS_PER_WHOLE;
}

/**
 * Decides what each rule gets (FR-15, FR-19). Percentages use the whole base, which never shrinks
 * as rules run. Each rule gets its full amount if what is left covers it and is skipped
 * otherwise, never part-paid; later rules still get their turn. The total never exceeds the
 * available funds. Pure and deterministic.
 */
export function planSplit(input: {
  baseMinor: bigint;
  availableMinor: bigint;
  rules: readonly PlanRule[];
}): SplitPlan {
  const { baseMinor, availableMinor } = input;
  if (availableMinor < 0n) throw new RangeError('Available funds cannot be negative');
  if (baseMinor < availableMinor) throw new RangeError('The base cannot be below the funds');
  for (const rule of input.rules) assertValidAllocation(rule);

  let remaining = availableMinor;
  const allocations = executionOrder(input.rules).map((rule): PlannedAllocation => {
    const requestedMinor = requestedAmount(rule.allocation, baseMinor);
    const before = remaining;
    if (requestedMinor === 0n) {
      return skip(rule.id, requestedMinor, before, 'rounds_to_zero');
    }
    if (requestedMinor > remaining) {
      return skip(rule.id, requestedMinor, before, 'insufficient_funds');
    }
    remaining -= requestedMinor;
    return {
      ruleId: rule.id,
      requestedMinor,
      availableMinor: before,
      outcome: { type: 'allocate' },
    };
  });
  return { allocations, allocatedMinor: availableMinor - remaining, remainingMinor: remaining };
}

function skip(
  ruleId: string,
  requestedMinor: bigint,
  availableMinor: bigint,
  reason: SkipReason,
): PlannedAllocation {
  return { ruleId, requestedMinor, availableMinor, outcome: { type: 'skip', reason } };
}

function assertValidAllocation(rule: PlanRule): void {
  const { allocation } = rule;
  if (allocation.method === 'fixed' && allocation.amountMinor <= 0n) {
    throw new RangeError(`Rule ${rule.id} has a fixed amount that is not positive`);
  }
  if (
    allocation.method === 'percentage' &&
    (!Number.isInteger(allocation.basisPoints) ||
      allocation.basisPoints < 1 ||
      allocation.basisPoints > 10_000)
  ) {
    throw new RangeError(`Rule ${rule.id} has basis points outside 1 to 10000`);
  }
}
