import { describe, expect, it } from 'vitest';
import { payCycleOf } from '../../src/core/split-engine/pay-cycle.js';
import {
  executionOrder,
  planSplit,
  requestedAmount,
  type PlanRule,
} from '../../src/core/split-engine/plan.js';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute));

function fixed(id: string, amountMinor: bigint, priority = 1, minute = 0): PlanRule {
  return { id, priority, createdAt: at(minute), allocation: { method: 'fixed', amountMinor } };
}

function percent(id: string, basisPoints: number, priority = 1, minute = 0): PlanRule {
  return { id, priority, createdAt: at(minute), allocation: { method: 'percentage', basisPoints } };
}

const outcomes = (plan: ReturnType<typeof planSplit>) =>
  plan.allocations.map((allocation) => [
    allocation.ruleId,
    allocation.requestedMinor,
    allocation.outcome.type === 'skip' ? allocation.outcome.reason : 'allocate',
  ]);

describe('executionOrder', () => {
  it('runs priority 1 first, then the earlier rule, then the lower id', () => {
    const rules = [
      fixed('c', 1n, 2, 0),
      fixed('b', 1n, 1, 5),
      fixed('a', 1n, 1, 5),
      fixed('d', 1n, 1, 1),
    ];
    expect(executionOrder(rules).map((rule) => rule.id)).toEqual(['d', 'a', 'b', 'c']);
  });
});

describe('requestedAmount', () => {
  it('takes basis points of the base and rounds down', () => {
    expect(requestedAmount({ method: 'percentage', basisPoints: 3333 }, 100n)).toBe(33n);
    expect(requestedAmount({ method: 'percentage', basisPoints: 2500 }, 50_000_000n)).toBe(
      12_500_000n,
    );
    expect(requestedAmount({ method: 'percentage', basisPoints: 10_000 }, 999n)).toBe(999n);
    expect(requestedAmount({ method: 'fixed', amountMinor: 7n }, 1n)).toBe(7n);
  });
});

describe('planSplit', () => {
  it('allocates in priority order and leaves the rest in the salary account', () => {
    const plan = planSplit({
      baseMinor: 50_000_000n,
      availableMinor: 50_000_000n,
      rules: [percent('save', 2000, 2), fixed('rent', 15_000_000n, 1)],
    });
    expect(outcomes(plan)).toEqual([
      ['rent', 15_000_000n, 'allocate'],
      ['save', 10_000_000n, 'allocate'],
    ]);
    expect(plan.allocatedMinor).toBe(25_000_000n);
    expect(plan.remainingMinor).toBe(25_000_000n);
  });

  it('skips a rule it cannot pay in full and keeps going with later rules', () => {
    const plan = planSplit({
      baseMinor: 10_000n,
      availableMinor: 10_000n,
      rules: [fixed('big', 8_000n, 1), fixed('too-big', 5_000n, 2), fixed('small', 2_000n, 3)],
    });
    expect(outcomes(plan)).toEqual([
      ['big', 8_000n, 'allocate'],
      ['too-big', 5_000n, 'insufficient_funds'],
      ['small', 2_000n, 'allocate'],
    ]);
    expect(plan.allocations[1]?.availableMinor).toBe(2_000n);
    expect(plan.remainingMinor).toBe(0n);
  });

  it('takes percentages from the whole base, not what is left', () => {
    const plan = planSplit({
      baseMinor: 10_000n,
      availableMinor: 10_000n,
      rules: [percent('first', 6000, 1), percent('second', 5000, 2), percent('third', 4000, 3)],
    });
    expect(outcomes(plan)).toEqual([
      ['first', 6_000n, 'allocate'],
      ['second', 5_000n, 'insufficient_funds'],
      ['third', 4_000n, 'allocate'],
    ]);
  });

  it('never allocates more than is available, even when the base is larger', () => {
    const plan = planSplit({
      baseMinor: 100_000n,
      availableMinor: 30_000n,
      rules: [percent('half', 5000, 1), percent('quarter', 2500, 2)],
    });
    expect(outcomes(plan)).toEqual([
      ['half', 50_000n, 'insufficient_funds'],
      ['quarter', 25_000n, 'allocate'],
    ]);
    expect(plan.allocatedMinor).toBeLessThanOrEqual(30_000n);
  });

  it('skips a percentage that rounds down to nothing', () => {
    const plan = planSplit({ baseMinor: 99n, availableMinor: 99n, rules: [percent('tiny', 1)] });
    expect(outcomes(plan)).toEqual([['tiny', 0n, 'rounds_to_zero']]);
    expect(plan.allocatedMinor).toBe(0n);
  });

  it('rounding never pushes the total over the funds', () => {
    for (let base = 1n; base <= 500n; base += 7n) {
      const plan = planSplit({
        baseMinor: base,
        availableMinor: base,
        rules: [percent('a', 3333), percent('b', 3333), percent('c', 3334)],
      });
      expect(plan.allocatedMinor).toBeLessThanOrEqual(base);
      expect(plan.allocatedMinor + plan.remainingMinor).toBe(base);
    }
  });

  it('is deterministic whatever order the rules arrive in', () => {
    const rules = [fixed('a', 10n, 1, 2), fixed('b', 10n, 1, 1), percent('c', 5000, 2)];
    const forward = planSplit({ baseMinor: 30n, availableMinor: 30n, rules });
    const backward = planSplit({
      baseMinor: 30n,
      availableMinor: 30n,
      rules: [...rules].reverse(),
    });
    expect(backward).toEqual(forward);
  });

  it('plans nothing without rules, and refuses impossible inputs', () => {
    expect(planSplit({ baseMinor: 5n, availableMinor: 5n, rules: [] })).toEqual({
      allocations: [],
      allocatedMinor: 0n,
      remainingMinor: 5n,
    });
    expect(() => planSplit({ baseMinor: 5n, availableMinor: -1n, rules: [] })).toThrow(RangeError);
    expect(() => planSplit({ baseMinor: 4n, availableMinor: 5n, rules: [] })).toThrow(RangeError);
    expect(() =>
      planSplit({ baseMinor: 5n, availableMinor: 5n, rules: [fixed('zero', 0n)] }),
    ).toThrow(RangeError);
    expect(() =>
      planSplit({ baseMinor: 5n, availableMinor: 5n, rules: [percent('over', 10_001)] }),
    ).toThrow(RangeError);
  });
});

describe('payCycleOf', () => {
  it('uses the Lagos calendar month', () => {
    expect(payCycleOf(new Date('2026-12-31T22:59:59Z'))).toBe('2026-12');
    // 23:00 UTC on 31 December is midnight in Lagos.
    expect(payCycleOf(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01');
    expect(payCycleOf(new Date('2026-02-01T00:00:00+01:00'))).toBe('2026-02');
  });
});
