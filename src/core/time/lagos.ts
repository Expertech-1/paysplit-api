/** PaySplit's calendar: Nigerian time (WAT, UTC+1 all year, no daylight saving). */
export const LAGOS_TIME_ZONE = 'Africa/Lagos';

const LAGOS_OFFSET = '+01:00';
const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The moment a Lagos calendar day (YYYY-MM-DD) starts. */
export function startOfLagosDay(day: string): Date {
  const start = ISO_DAY.test(day) ? new Date(`${day}T00:00:00${LAGOS_OFFSET}`) : new Date(NaN);
  if (Number.isNaN(start.getTime())) throw new RangeError(`Invalid day "${day}"`);
  return start;
}

/** The moment after a Lagos calendar day ends (the next day's start). */
export function endOfLagosDay(day: string): Date {
  return new Date(startOfLagosDay(day).getTime() + DAY_MS);
}

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: LAGOS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The Lagos calendar day (YYYY-MM-DD) a moment falls on. */
export function lagosDayOf(at: Date): string {
  return dayFormat.format(at);
}

const dateTimeFormat = new Intl.DateTimeFormat('en-NG', {
  timeZone: LAGOS_TIME_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** A moment as people read it in Lagos, e.g. "12 Dec 2026, 10:45". */
export function formatLagosDateTime(at: Date): string {
  return dateTimeFormat.format(at);
}

const dateFormat = new Intl.DateTimeFormat('en-NG', {
  timeZone: LAGOS_TIME_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** A Lagos calendar day (YYYY-MM-DD) as people read it, e.g. "1 Dec 2026". */
export function formatLagosDay(day: string): string {
  return dateFormat.format(startOfLagosDay(day));
}
