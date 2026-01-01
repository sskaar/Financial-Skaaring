/**
 * Recurring charge detection and subscription signals (docs/DESIGN.md §10.13). Pure and
 * deterministic: no database, no clock (callers pass `today`). Dates are UTC midnight, the
 * same convention as src/server/import/dateUtils.ts.
 */
import { daysUntil, previousRenewalDate } from "./schedule";

export interface Charge {
  /** Uppercase normalized description (§7.2); the grouping key. */
  normalizedDesc: string;
  /** Best-effort merchant name, used only for display. */
  merchant: string | null;
  postedDate: Date;
  /** Positive cents charged. */
  amountCents: number;
}

export interface Cadence {
  intervalMonths: 1 | 3 | 6 | 12;
  /** Inclusive range of days between consecutive charges. */
  minDays: number;
  maxDays: number;
  /** Charges needed before it counts as recurring. */
  minCharges: number;
  /** Largest allowed spread of amounts around the median, as a fraction (0 = identical). */
  amountTolerance: number;
}

export const CADENCES: readonly Cadence[] = [
  { intervalMonths: 1, minDays: 28, maxDays: 33, minCharges: 3, amountTolerance: 0.1 },
  { intervalMonths: 3, minDays: 85, maxDays: 95, minCharges: 2, amountTolerance: 0 },
  { intervalMonths: 6, minDays: 175, maxDays: 190, minCharges: 2, amountTolerance: 0 },
  { intervalMonths: 12, minDays: 350, maxDays: 380, minCharges: 2, amountTolerance: 0 },
];

export interface RecurringSuggestion {
  /** Display name: the merchant when known, else the normalized description. */
  name: string;
  /** The normalized description to match future charges against, and to dismiss. */
  pattern: string;
  amountCents: number;
  intervalMonths: number;
  /** The last charge date; the next renewal derives from it exactly as for a tracked subscription. */
  lastChargeDate: Date;
  chargeCount: number;
}

const DAY_MS = 86_400_000;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function matchCadence(dates: Date[], amounts: number[]): Cadence | null {
  const gaps: number[] = [];
  for (let i = 1; i < dates.length; i += 1) {
    gaps.push(Math.round((dates[i].getTime() - dates[i - 1].getTime()) / DAY_MS));
  }
  for (const cadence of CADENCES) {
    if (dates.length < cadence.minCharges) continue;
    const onCadence = gaps.filter((g) => g >= cadence.minDays && g <= cadence.maxDays).length;
    if (onCadence < Math.max(1, gaps.length - 1)) continue;
    const mid = median(amounts);
    const spread = Math.max(...amounts.map((a) => Math.abs(a - mid)));
    if (cadence.amountTolerance === 0 ? spread !== 0 : spread > mid * cadence.amountTolerance) continue;
    return cadence;
  }
  return null;
}

/** Statement text a tracked subscription claims: its match pattern, or its name when that is long enough to be specific. */
export function isCovered(
  normalizedDesc: string,
  tracked: ReadonlyArray<{ name: string; matchPattern: string | null }>,
): boolean {
  const desc = normalizedDesc.toUpperCase();
  return tracked.some((s) => {
    if (s.matchPattern && desc.includes(s.matchPattern.toUpperCase())) return true;
    const name = s.name.trim().toUpperCase();
    return name.length >= 4 && desc.includes(name);
  });
}

/**
 * Suggests recurring charges from posted debits. `charges` must already exclude transfers,
 * deposits, placeholders and charges kept out of the budget. A group whose latest charge is
 * more than half a cadence past its expected date is treated as ended and not suggested.
 */
export function detectRecurring(
  charges: readonly Charge[],
  options: {
    today: Date;
    tracked?: ReadonlyArray<{ name: string; matchPattern: string | null }>;
    dismissed?: ReadonlySet<string>;
  },
): RecurringSuggestion[] {
  const groups = new Map<string, Charge[]>();
  for (const charge of charges) {
    if (charge.amountCents <= 0) continue;
    const list = groups.get(charge.normalizedDesc);
    if (list) list.push(charge);
    else groups.set(charge.normalizedDesc, [charge]);
  }

  const out: RecurringSuggestion[] = [];
  for (const [pattern, list] of groups) {
    if (options.dismissed?.has(pattern)) continue;
    if (options.tracked && isCovered(pattern, options.tracked)) continue;

    // Two charges on one day (a duplicate or a retry) are one occurrence.
    const sorted = [...list].sort((a, b) => a.postedDate.getTime() - b.postedDate.getTime());
    const distinct = sorted.filter((c, i) => i === 0 || c.postedDate.getTime() !== sorted[i - 1].postedDate.getTime());
    const cadence = matchCadence(
      distinct.map((c) => c.postedDate),
      distinct.map((c) => c.amountCents),
    );
    if (!cadence) continue;

    const last = distinct[distinct.length - 1];
    const sinceLast = Math.round((options.today.getTime() - last.postedDate.getTime()) / DAY_MS);
    if (sinceLast > Math.round(cadence.maxDays * 1.5)) continue;

    out.push({
      name: last.merchant?.trim() || pattern,
      pattern,
      amountCents: last.amountCents,
      intervalMonths: cadence.intervalMonths,
      lastChargeDate: last.postedDate,
      chargeCount: distinct.length,
    });
  }

  return out.sort((a, b) => b.lastChargeDate.getTime() - a.lastChargeDate.getTime() || a.name.localeCompare(b.name));
}

export interface SubscriptionSignals {
  /** The last matching charge differed from the stored amount. */
  priceChange: { newAmountCents: number } | null;
  /** A renewal passed more than 5 days ago and no matching charge has posted since. */
  missingCharge: boolean;
}

export const MISSING_CHARGE_GRACE_DAYS = 5;

/**
 * Signals for an active, matchable subscription. `lastCharge` is the most recent posted
 * debit matching its statement text, if any.
 */
export function subscriptionSignals(
  sub: { amountCents: number; intervalMonths: number; anchorDate: Date },
  lastCharge: { postedDate: Date; amountCents: number } | null,
  today: Date,
): SubscriptionSignals {
  const priceChange =
    lastCharge && lastCharge.amountCents !== sub.amountCents ? { newAmountCents: lastCharge.amountCents } : null;

  const due = previousRenewalDate(sub.anchorDate, sub.intervalMonths, today);
  let missingCharge = false;
  if (due && daysUntil(today, due) > MISSING_CHARGE_GRACE_DAYS) {
    // A charge may post a few days either side of the renewal date.
    const earliest = due.getTime() - MISSING_CHARGE_GRACE_DAYS * DAY_MS;
    missingCharge = !lastCharge || lastCharge.postedDate.getTime() < earliest;
  }
  return { priceChange, missingCharge };
}
