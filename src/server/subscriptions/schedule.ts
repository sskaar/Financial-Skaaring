/**
 * Pure renewal math for the subscriptions tracker (docs/DESIGN.md §10.11). No database.
 *
 * A subscription renews on its anchor date plus whole multiples of its interval, in
 * calendar months. The day of month is always taken from the ANCHOR, not from the
 * previous renewal, so a Jan 31 anchor renews Feb 28, then Mar 31 (it does not drift
 * to the 28th for good). Dates are UTC midnight, the same convention as
 * src/server/import/dateUtils.ts.
 */
import { lastDayOfMonth } from "@/server/import/dateUtils";

export const INTERVAL_OPTIONS: ReadonlyArray<{ months: number; label: string }> = [
  { months: 1, label: "Monthly" },
  { months: 3, label: "Every 3 months" },
  { months: 6, label: "Every 6 months" },
  { months: 12, label: "Yearly" },
];

export function intervalLabel(intervalMonths: number): string {
  return INTERVAL_OPTIONS.find((o) => o.months === intervalMonths)?.label ?? `Every ${intervalMonths} months`;
}

/** The anchor's `occurrence`-th renewal (0 = the anchor itself). */
export function renewalDate(anchor: Date, intervalMonths: number, occurrence: number): Date {
  const monthIndex = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + occurrence * intervalMonths;
  const year = Math.floor(monthIndex / 12);
  const month = (monthIndex % 12) + 1;
  const day = Math.min(anchor.getUTCDate(), lastDayOfMonth(year, month));
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * The first renewal on or after `today` (UTC midnight). An anchor still in the future
 * is itself the next renewal. A charge dated today counts as upcoming, so it stays on
 * the list until the day is over.
 */
export function nextRenewalDate(anchor: Date, intervalMonths: number, today: Date): Date {
  if (anchor.getTime() >= today.getTime()) return anchor;
  const monthsElapsed =
    (today.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (today.getUTCMonth() - anchor.getUTCMonth());
  // Start one interval early so the day-of-month clamp can never put us past the answer.
  let occurrence = Math.max(0, Math.floor(monthsElapsed / intervalMonths) - 1);
  let candidate = renewalDate(anchor, intervalMonths, occurrence);
  while (candidate.getTime() < today.getTime()) {
    occurrence += 1;
    candidate = renewalDate(anchor, intervalMonths, occurrence);
  }
  return candidate;
}

/**
 * The latest renewal on or before `today`, or null when the anchor is still in the future
 * (nothing has come due yet).
 */
export function previousRenewalDate(anchor: Date, intervalMonths: number, today: Date): Date | null {
  if (anchor.getTime() > today.getTime()) return null;
  const monthsElapsed =
    (today.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (today.getUTCMonth() - anchor.getUTCMonth());
  // Start one interval late and walk back, so the day-of-month clamp can never skip the answer.
  for (let occurrence = Math.floor(monthsElapsed / intervalMonths) + 1; occurrence > 0; occurrence -= 1) {
    const candidate = renewalDate(anchor, intervalMonths, occurrence);
    if (candidate.getTime() <= today.getTime()) return candidate;
  }
  return anchor;
}

/** What this costs per month, in whole cents (a yearly $86.10 is $7.18 a month). */
export function monthlyEquivalentCents(amountCents: number, intervalMonths: number): number {
  return Math.round(amountCents / intervalMonths);
}

/** What this costs over twelve months. */
export function yearlyCents(amountCents: number, intervalMonths: number): number {
  return Math.round((amountCents * 12) / intervalMonths);
}

export function daysUntil(date: Date, today: Date): number {
  return Math.round((date.getTime() - today.getTime()) / 86_400_000);
}
