import { addDays, addMonths, endOfMonth, format, getDaysInMonth, parseISO, startOfMonth } from 'date-fns';

/** A stretch of days an account's entries are shown for: a calendar month or a card's billing cycle. */
export interface Period {
  from: string;  // yyyy-MM-dd, inclusive
  to: string;    // yyyy-MM-dd, inclusive
}

const iso = (d: Date) => format(d, 'yyyy-MM-dd');

/** The card's closing date in the month of `d`; a day past the month's end closes on its last day. */
function closeIn(d: Date, closeDay: number) {
  const first = startOfMonth(d);
  return new Date(first.getFullYear(), first.getMonth(), Math.min(closeDay, getDaysInMonth(first)));
}

/**
 * The billing cycle `offset` cycles from the one `today` falls in (0 = current, -1 = last).
 * A cycle runs from the day after one closing date up to and including the next, so once
 * the closing day has passed, today belongs to the next cycle.
 */
export function billingCycle(today: string, closeDay: number, offset = 0): Period {
  const t = parseISO(today);
  let close = closeIn(t, closeDay);
  if (t > close) close = closeIn(addMonths(startOfMonth(t), 1), closeDay);
  const end = closeIn(addMonths(startOfMonth(close), offset), closeDay);
  const start = addDays(closeIn(addMonths(startOfMonth(end), -1), closeDay), 1);
  return { from: iso(start), to: iso(end) };
}

/** The calendar month `offset` months from today's. */
export function calendarMonth(today: string, offset = 0): Period {
  const first = addMonths(startOfMonth(parseISO(today)), offset);
  return { from: iso(first), to: iso(endOfMonth(first)) };
}

/** The date an entry counts on for a card's cycle: its billing date when it has one. */
export const cycleDate = (t: { date: string; billing_date?: string | null }) => t.billing_date || t.date;
