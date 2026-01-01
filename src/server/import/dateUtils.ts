import { APP_TIMEZONE } from "@/server/timezone";

/**
 * Pure date helpers (docs/DESIGN.md §7).
 *
 * A transaction's date is a calendar day with no time-of-day component. Every date is therefore
 * represented internally as a UTC-midnight `Date` for that calendar day, and every read, format
 * and diff below uses the UTC getters/setters exclusively. This keeps formatting and the ±5-day
 * window math fully independent of the host machine's local timezone. The configured timezone
 * (`APP_TIMEZONE`, see src/server/timezone.ts) governs *interpreting a moment in time* (for
 * example "what month is 'now'"), which does not arise where there is no time-of-day to place.
 */

const MS_PER_DAY = 86_400_000;

/** Format a UTC-midnight Date as YYYY-MM-DD, per §7.3's fingerprint spec. */
export function formatDateYYYYMMDD(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Whole-day difference between two UTC-midnight dates (always >= 0). */
export function daysBetweenUTC(a: Date, b: Date): number {
  return Math.round(Math.abs(a.getTime() - b.getTime()) / MS_PER_DAY);
}

/** Add (or subtract, with a negative count) whole days to a UTC-midnight date. */
export function addUTCDays(date: Date, days: number): Date {
  const result = new Date(date.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

// ---------------------------------------------------------------------------
// Phase 5 additions (docs/DESIGN.md §10) — month-boundary arithmetic for the
// budget engine. Per this phase's task brief: reuse this file's established
// UTC-midnight-day convention (not a different/"more correct" IANA-timezone
// approach) so month-window math stays internally consistent with the
// already-shipped ±5-day pending->posted window (§7.4) and ±3-day
// reconciliation window (§8.1) above.
// ---------------------------------------------------------------------------

/**
 * Current `{year, month}` in America/Chicago, independent of host TZ
 * (CLAUDE.md golden rule 8). Mirrors prisma/seed.ts's private helper of the
 * same name/signature byte-for-byte (seed.ts intentionally stays
 * dependency-free from src/, since it seeds a database before any app-code
 * assumptions apply) — every other caller needing "what month is it right
 * now" (e.g. Phase 6's /settings usage page) should import this one instead
 * of re-deriving a second timezone technique.
 */
export function currentYearMonthInChicago(now: Date = new Date()): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: APP_TIMEZONE,
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);

  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);

  if (!Number.isInteger(year) || !Number.isInteger(month)) {
    throw new Error("Failed to compute current year/month in America/Chicago");
  }

  return { year, month };
}

export interface MonthDateRange {
  /** UTC midnight of the 1st of (year, month) — inclusive lower bound. */
  start: Date;
  /** UTC midnight of the 1st of the following month — EXCLUSIVE upper bound. */
  end: Date;
}

/**
 * Computes the half-open `[start, end)` UTC-midnight date range for a given
 * calendar month, e.g. `getMonthDateRange(2026, 8)` -> `[2026-08-01,
 * 2026-09-01)`. `month` is 1-12, matching BudgetMonth.month (§6). Query
 * callers should filter with `postedDate: { gte: start, lt: end }`.
 */
export function getMonthDateRange(year: number, month: number): MonthDateRange {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid month: ${month} (expected an integer 1-12)`);
  }
  if (!Number.isInteger(year)) {
    throw new Error(`Invalid year: ${year}`);
  }
  // Date.UTC(year, 12, 1) correctly rolls over to January of year+1, so
  // December needs no special-casing here.
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 1)),
  };
}

/** The calendar month immediately after (year, month), rolling Dec -> Jan of year+1. */
export function nextCalendarMonth(year: number, month: number): { year: number; month: number } {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid month: ${month} (expected an integer 1-12)`);
  }
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

/**
 * The last day-of-month (28-31) for a given (year, month). Day 0 of the
 * *following* month is the last day of `month` — a standard trick with
 * Date.UTC's rollover semantics.
 */
export function lastDayOfMonth(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid month: ${month} (expected an integer 1-12)`);
  }
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Re-anchors a UTC-midnight date's day-of-month into a different (year,
 * month), clamping to that month's actual last day if it doesn't have that
 * many days (e.g. Jan 31 -> Feb 28/29). Used by rollForwardMonth (§10.1) to
 * shift an Income.expectedDate forward into the new month rather than
 * copying the literal old (now-wrong-month) date unchanged.
 */
export function shiftDateToMonth(date: Date, year: number, month: number): Date {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid month: ${month} (expected an integer 1-12)`);
  }
  const day = date.getUTCDate();
  const clampedDay = Math.min(day, lastDayOfMonth(year, month));
  return new Date(Date.UTC(year, month - 1, clampedDay));
}

// ---------------------------------------------------------------------------
// Phase 6 additions (docs/DESIGN.md §13 Phase 6) — dashboard "month progress"
// indicator ("Day X of N · Y% through the month"). Reuses the same
// Intl.DateTimeFormat America/Chicago technique as currentYearMonthInChicago
// above (itself mirroring prisma/seed.ts's helper), extended to also read
// the day-of-month, rather than inventing a second timezone technique.
// ---------------------------------------------------------------------------

/**
 * Current `{year, month, day}` in America/Chicago, independent of host TZ
 * (CLAUDE.md golden rule 8). Same technique as currentYearMonthInChicago,
 * extended with the day field so the dashboard can tell whether the
 * displayed BudgetMonth is the real current calendar month and, if so, how
 * far through it "today" is.
 */
export function currentDateInChicago(now: Date = new Date()): {
  year: number;
  month: number;
  day: number;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: APP_TIMEZONE,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(now);

  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);

  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new Error("Failed to compute current date in America/Chicago");
  }

  return { year, month, day };
}
