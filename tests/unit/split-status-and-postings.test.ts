import { describe, expect, it } from 'vitest';
import {
  transferReservationPosting,
  transferSettlementPosting,
} from '../../src/core/ledger/beneficiary-transfer.js';
import { assertBalancedPosting, reversalOf } from '../../src/core/ledger/posting.js';
import { canMoveTransfer, executionStatus } from '../../src/core/split-engine/status.js';

describe('executionStatus', () => {
  it.each([
    [['successful', 'successful'], 'successful'],
    [['successful', 'pending'], 'pending'],
    [['successful', 'skipped'], 'partially_completed'],
    [['successful', 'failed'], 'partially_completed'],
    [['skipped', 'failed'], 'failed'],
    [['skipped'], 'failed'],
  ] as const)('%j is %s', (statuses, expected) => {
    expect(executionStatus(statuses)).toBe(expected);
  });
});

describe('canMoveTransfer', () => {
  it('only moves forward', () => {
    expect(canMoveTransfer('queued', 'pending')).toBe(true);
    expect(canMoveTransfer('pending', 'successful')).toBe(true);
    expect(canMoveTransfer('successful', 'reversed')).toBe(true);
    expect(canMoveTransfer('pending', 'queued')).toBe(false);
    expect(canMoveTransfer('successful', 'failed')).toBe(false);
    expect(canMoveTransfer('successful', 'pending')).toBe(false);
    expect(canMoveTransfer('failed', 'successful')).toBe(false);
    expect(canMoveTransfer('reversed', 'successful')).toBe(false);
    expect(canMoveTransfer('pending', 'pending')).toBe(false);
  });
});

describe('beneficiary transfer postings', () => {
  const accounts = { salary: 's', clearing: 'c', settlement: 'p', fees: 'f' };

  it('reserves salary in clearing and reverses back to salary', () => {
    const reservation = transferReservationPosting({
      reference: 'split:e:r',
      currency: 'NGN',
      amountMinor: 500n,
      accounts,
    });
    expect(reservation.lines).toEqual([
      { accountId: 's', amountMinor: 500n },
      { accountId: 'c', amountMinor: -500n },
    ]);
    const returned = reversalOf({ id: 't1', currency: 'NGN', lines: reservation.lines }, 'x');
    expect(returned.lines).toEqual([
      { accountId: 's', amountMinor: -500n },
      { accountId: 'c', amountMinor: 500n },
    ]);
  });

  it('settles from our provider balance, fee included', () => {
    const settled = transferSettlementPosting({
      reference: 'transfer:t:settled',
      currency: 'NGN',
      amountMinor: 500n,
      feeMinor: 10n,
      accounts,
    });
    expect(settled.lines).toEqual([
      { accountId: 'c', amountMinor: 500n },
      { accountId: 'f', amountMinor: 10n },
      { accountId: 'p', amountMinor: -510n },
    ]);
    expect(() => {
      assertBalancedPosting(settled);
    }).not.toThrow();
    expect(
      transferSettlementPosting({ ...settled, amountMinor: 500n, feeMinor: 0n, accounts }).lines,
    ).toHaveLength(2);
  });
});
