/**
 * Pure stacking math for the Money tab's "Balance by Account" area chart (client-safe).
 *
 * Each day, the accounts' balances are stacked bottom to top in a fixed order, so the top
 * edge is the total held and each band's thickness is that account's piece. `share` mode
 * scales every day to 100% so the bands show each account's share of the total instead.
 * Only money held is stacked: a balance below zero is drawn as zero (what is owed is not a
 * piece of what the household has).
 */
import type { WealthDay } from "./wealthSeries";

export type StackMode = "amount" | "share";

export interface StackLayer {
  id: string;
  /** Per day: the band's bottom and top, in cents (amount) or percent (share). */
  lower: number[];
  upper: number[];
}

export interface Stacked {
  layers: StackLayer[];
  /** Per day: total money held, in cents (in both modes; share mode scales the bands only). */
  totalsCents: number[];
}

export function stackDays(days: ReadonlyArray<WealthDay>, accountIds: ReadonlyArray<string>, mode: StackMode): Stacked {
  const layers: StackLayer[] = accountIds.map((id) => ({ id, lower: [], upper: [] }));
  const totalsCents: number[] = [];

  for (const day of days) {
    const values = accountIds.map((id) => Math.max(0, day.byAccount[id] ?? 0));
    const total = values.reduce((s, v) => s + v, 0);
    totalsCents.push(total);
    let running = 0;
    values.forEach((v, i) => {
      const scaled = mode === "share" ? (total === 0 ? 0 : (v / total) * 100) : v;
      layers[i].lower.push(running);
      running += scaled;
      layers[i].upper.push(running);
    });
  }
  return { layers, totalsCents };
}

/** Share of the total as a whole percent for display (0 when nothing is held). */
export function sharePercent(valueCents: number, totalCents: number): number {
  return totalCents <= 0 ? 0 : Math.round((Math.max(0, valueCents) / totalCents) * 100);
}
