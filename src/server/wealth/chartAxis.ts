/**
 * Pure helpers for the Money tab's growth chart (client-safe: no Prisma).
 * Net worth is a level, not a flow, so unlike the Money in & out chart its axis
 * does not start at zero: a $48,000 balance moving $900 would be a flat line on a
 * zero-based axis. The axis hugs the data instead (docs/DESIGN.md §10.10).
 */
import type { WealthDay } from "./wealthSeries";

export interface RangeAxis {
  minCents: number;
  maxCents: number;
  stepCents: number;
  ticksCents: number[];
}

/** A clean axis covering [lo, hi]: the smallest 1/2/5 x 10^k dollar step giving at most five intervals. */
export function niceRangeAxis(loCents: number, hiCents: number): RangeAxis {
  const spanDollars = Math.max(hiCents - loCents, 100) / 100; // never a zero-height axis
  const MAX_STEPS = 5;
  const startPower = Math.floor(Math.log10(spanDollars / 10));
  const candidates: number[] = [];
  for (let power = startPower; power <= startPower + 5; power++) {
    for (const m of [1, 2, 5]) candidates.push(m * 10 ** power);
  }
  candidates.sort((a, b) => a - b);
  let stepCents = Math.round(candidates[candidates.length - 1] * 100);
  for (const step of candidates) {
    const cents = Math.max(1, Math.round(step * 100));
    const min = Math.floor(loCents / cents) * cents;
    const max = Math.ceil(hiCents / cents) * cents;
    if ((max - min) / cents <= MAX_STEPS) {
      stepCents = cents;
      break;
    }
  }
  const minCents = Math.floor(loCents / stepCents) * stepCents;
  let maxCents = Math.ceil(hiCents / stepCents) * stepCents;
  if (maxCents === minCents) maxCents += stepCents;
  const ticksCents: number[] = [];
  for (let t = minCents; t <= maxCents; t += stepCents) ticksCents.push(t);
  return { minCents, maxCents, stepCents, ticksCents };
}

export type WealthRange = "30d" | "90d" | "all";

/** The slice of days to plot: the last N days (inclusive of today), or everything. */
export function sliceRange(days: ReadonlyArray<WealthDay>, range: WealthRange): WealthDay[] {
  if (range === "all") return [...days];
  const n = range === "30d" ? 30 : 90;
  return days.slice(Math.max(0, days.length - n));
}

/** Change in net over a slice: last minus first. */
export function growthCents(slice: ReadonlyArray<WealthDay>): number {
  if (slice.length < 2) return 0;
  return slice[slice.length - 1].netCents - slice[0].netCents;
}

/** Tick label: full under $10,000 of magnitude, else compact — one style per axis. */
export function formatWealthTick(cents: number, axis: RangeAxis): string {
  const big = Math.max(Math.abs(axis.minCents), Math.abs(axis.maxCents)) >= 10_000 * 100;
  const sign = cents < 0 ? "−" : "";
  const dollars = Math.abs(Math.round(cents / 100));
  if (big) return `${sign}$${(dollars / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })}K`;
  return `${sign}$${dollars.toLocaleString("en-US")}`;
}
