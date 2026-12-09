import { describe, expect, it } from 'vitest';
import { retryDelayMs } from '../../src/jobs/outbox-worker.js';

describe('retryDelayMs', () => {
  it('backs off exponentially and caps at one hour', () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(retryDelayMs(20)).toBe(3_600_000);
  });
});
