export type AllocationStatus = 'pending' | 'successful' | 'failed' | 'skipped';
export type ExecutionStatus = 'pending' | 'successful' | 'partially_completed' | 'failed';

/**
 * FR-19: pending while any transfer awaits its outcome; successful when every rule got its money;
 * partially completed when some did; failed when none did.
 */
export function executionStatus(allocations: readonly AllocationStatus[]): ExecutionStatus {
  if (allocations.includes('pending')) return 'pending';
  const successful = allocations.filter((status) => status === 'successful').length;
  if (successful > 0 && successful === allocations.length) return 'successful';
  return successful > 0 ? 'partially_completed' : 'failed';
}

export type TransferState = 'queued' | 'pending' | 'successful' | 'failed' | 'reversed';

const NEXT_STATES: Record<TransferState, readonly TransferState[]> = {
  queued: ['pending', 'successful', 'failed', 'reversed'],
  pending: ['successful', 'failed', 'reversed'],
  // A paid transfer can still be returned by the bank.
  successful: ['reversed'],
  failed: [],
  reversed: [],
};

/** Transfer status never goes back, and never leaves failed or reversed. */
export function canMoveTransfer(from: TransferState, to: TransferState): boolean {
  return NEXT_STATES[from].includes(to);
}

export function isFinalTransferState(state: TransferState): boolean {
  return state === 'failed' || state === 'reversed' || state === 'successful';
}
