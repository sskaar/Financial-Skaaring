/**
 * Pure math for the dashboard's "Money in & out" chart: no Prisma, no React, so
 * the chart (a Client Component) and the tests can both use it.
 *
 * The chart plots RUNNING totals through the month: money in (it steps up on
 * paydays) and money out (it climbs as you spend). The gap between the lines is
 * what's left of what came in.
 */

export interface MoneyFlowDay {
  /** Day of the month, 1-based. */
  day: number;
  /** Money that arrived that day, in cents (never negative). */
  inCents: number;
  /**
   * Money that went out that day, in cents. Net of refunds and recouped amounts,
   * so a day with a refund bigger than its spending can be negative.
   */
  outCents: number;
}

export interface CumulativePoint {
  day: number;
  inCents: number;
  outCents: number;
}

/** Running in/out totals for days 1..throughDay (days past throughDay are in the future and left off). */
export function cumulativeFlow(days: ReadonlyArray<MoneyFlowDay>, throughDay: number): CumulativePoint[] {
  const points: CumulativePoint[] = [];
  let inCents = 0;
  let outCents = 0;
  for (const d of [...days].sort((a, b) => a.day - b.day)) {
    if (d.day > throughDay) break;
    inCents += d.inCents;
    outCents += d.outCents;
    points.push({ day: d.day, inCents, outCents });
  }
  return points;
}

export interface Axis {
  /** Top of the axis, in cents: a clean multiple of `stepCents` at or above the data. */
  maxCents: number;
  stepCents: number;
  /** 0, step, 2*step ... maxCents. */
  ticksCents: number[];
}

/**
 * A clean y-axis for values from 0 to `dataMaxCents`: the SMALLEST step of 1, 2 or
 * 5 x a power of ten dollars that needs at most five steps. Smallest, so the axis
 * hugs the data instead of wasting the top of the chart ($4,270 gets $1,000 steps
 * and a $5,000 top, not $2,000 steps and $6,000). Always whole cents (it's a
 * display scale, never a money amount).
 */
export function niceAxis(dataMaxCents: number): Axis {
  const maxDollars = Math.max(dataMaxCents, 0) / 100;
  if (maxDollars <= 0) {
    return { maxCents: 100_00, stepCents: 50_00, ticksCents: [0, 50_00, 100_00] };
  }
  const MAX_STEPS = 5;
  const startPower = Math.floor(Math.log10(maxDollars / 10));
  const candidates: number[] = [];
  for (let power = startPower; power <= startPower + 4; power++) {
    for (const multiple of [1, 2, 5]) candidates.push(multiple * 10 ** power);
  }
  const stepDollars =
    candidates.sort((a, b) => a - b).find((step) => Math.ceil(maxDollars / step) <= MAX_STEPS) ??
    candidates[candidates.length - 1];
  const stepCents = Math.max(1, Math.round(stepDollars * 100));
  const tickCount = Math.max(1, Math.ceil(dataMaxCents / stepCents));
  const maxCents = tickCount * stepCents;
  const ticksCents = Array.from({ length: tickCount + 1 }, (_, i) => i * stepCents);
  return { maxCents, stepCents, ticksCents };
}

/**
 * An axis tick label. One style per axis: in full ("$2,000") while the axis stays
 * under $10,000, compact ("$15K") once it reaches it.
 */
export function formatAxisTick(cents: number, axisMaxCents: number): string {
  const dollars = Math.round(cents / 100);
  if (axisMaxCents >= 10_000 * 100) {
    return `$${(dollars / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })}K`;
  }
  return `$${dollars.toLocaleString("en-US")}`;
}

/** Whole-dollar-or-cents currency for tooltips and labels (display only). */
export function formatMoneyCents(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** A whole-dollar amount for compact labels ("$4,270"); display only. */
export function formatDollarsWhole(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

/**
 * Which day a pointer is over, as a 0..1 fraction of the plot's width: the nearest
 * day, kept inside 1..throughDay (days after today have no data to read).
 */
export function dayFromPosition(fraction: number, daysInMonth: number, throughDay: number): number {
  const day = Math.round(fraction * (daysInMonth - 1)) + 1;
  return Math.min(Math.max(day, 1), Math.max(1, throughDay));
}
