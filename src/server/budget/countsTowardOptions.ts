/**
 * The choices offered for "counts toward": the month before the charge posted, the
 * month it posted in (the default, stored as no override), and the month after.
 * Paying in advance (rent) or a little late are the real cases, so one month
 * either side is all a row needs; an override that was set to some other month is
 * kept in the list so it never silently disappears from the control.
 *
 * Pure (no Prisma/React) so the row and the tests share it.
 */
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export interface CountsTowardOption {
  /** "" = the month it posted (no override); otherwise "YYYY-MM". */
  value: string;
  label: string;
}

function monthKey(year: number, monthIndex: number): string {
  const d = new Date(Date.UTC(year, monthIndex, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthName(year: number, monthIndex: number): string {
  const d = new Date(Date.UTC(year, monthIndex, 1));
  return `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function countsTowardOptions(posted: Date, current: Date | null): CountsTowardOption[] {
  const y = posted.getUTCFullYear();
  const m = posted.getUTCMonth();
  const options: CountsTowardOption[] = [
    { value: monthKey(y, m - 1), label: monthName(y, m - 1) },
    { value: "", label: `${monthName(y, m)} (when it posted)` },
    { value: monthKey(y, m + 1), label: monthName(y, m + 1) },
  ];
  if (current) {
    const key = monthKey(current.getUTCFullYear(), current.getUTCMonth());
    if (!options.some((o) => o.value === key)) {
      options.push({ value: key, label: monthName(current.getUTCFullYear(), current.getUTCMonth()) });
    }
  }
  return options;
}

/** The option value to pre-select: the saved override, or "" for the month it posted. */
export function selectedCountsTowardValue(current: Date | null): string {
  return current ? monthKey(current.getUTCFullYear(), current.getUTCMonth()) : "";
}

/** "November 2026" for a saved override, or null when it counts in the month it posted. */
export function countsTowardLabel(current: Date | null): string | null {
  return current ? monthName(current.getUTCFullYear(), current.getUTCMonth()) : null;
}
