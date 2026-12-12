import { LAGOS_TIME_ZONE } from '../time/lagos.js';

/** Pay cycles follow the Nigerian calendar month. */
const monthFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: LAGOS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
});

/** The pay cycle (YYYY-MM, Africa/Lagos) a moment falls in. */
export function payCycleOf(at: Date): string {
  const parts = monthFormat.formatToParts(at);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  if (!year || !month) throw new RangeError('Could not work out the pay cycle');
  return `${year}-${month}`;
}
