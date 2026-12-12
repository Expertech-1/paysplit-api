import { describe, expect, it } from 'vitest';
import {
  endOfLagosDay,
  formatLagosDay,
  lagosDayOf,
  startOfLagosDay,
} from '../../src/core/time/lagos.js';

describe('Lagos calendar days', () => {
  it('starts a day at midnight WAT (23:00 UTC the day before)', () => {
    expect(startOfLagosDay('2026-12-01').toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(endOfLagosDay('2026-12-31').toISOString()).toBe('2026-12-31T23:00:00.000Z');
  });

  it('puts late-evening UTC moments on the next Lagos day', () => {
    expect(lagosDayOf(new Date('2026-12-31T22:59:59Z'))).toBe('2026-12-31');
    expect(lagosDayOf(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01-01');
  });

  it('formats a day for people', () => {
    expect(formatLagosDay('2026-12-01')).toBe('1 Dec 2026');
  });

  it.each(['2026-13-01', '2026-02-30x', '', '01-12-2026'])('rejects "%s"', (day) => {
    expect(() => startOfLagosDay(day)).toThrow(RangeError);
  });
});
