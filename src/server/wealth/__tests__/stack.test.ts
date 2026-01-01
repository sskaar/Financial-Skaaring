import { describe, expect, it } from "vitest";
import { sharePercent, stackDays } from "../stack";
import type { WealthDay } from "../wealthSeries";

const day = (d: string, byAccount: Record<string, number>): WealthDay => ({
  day: d,
  netCents: Object.values(byAccount).reduce((s, v) => s + v, 0),
  byAccount,
});

const days = [day("2026-11-01", { a: 300, b: 100 }), day("2026-11-02", { a: 600, b: 200 })];

describe("stackDays", () => {
  it("stacks balances bottom to top in the given order; the top edge is the total", () => {
    const s = stackDays(days, ["a", "b"], "amount");
    expect(s.layers[0].lower).toEqual([0, 0]);
    expect(s.layers[0].upper).toEqual([300, 600]);
    expect(s.layers[1].lower).toEqual([300, 600]);
    expect(s.layers[1].upper).toEqual([400, 800]);
    expect(s.totalsCents).toEqual([400, 800]);
  });

  it("share mode scales every day to 100%", () => {
    const s = stackDays(days, ["a", "b"], "share");
    expect(s.layers[0].upper).toEqual([75, 75]);
    expect(s.layers[1].upper).toEqual([100, 100]);
    expect(s.totalsCents).toEqual([400, 800]);
  });

  it("draws money owed as zero and survives an empty day", () => {
    const s = stackDays([day("d1", { a: 500, card: -200 }), day("d2", { a: 0, card: 0 })], ["a", "card"], "share");
    expect(s.layers[0].upper).toEqual([100, 0]);
    expect(s.layers[1].upper).toEqual([100, 0]);
    expect(s.totalsCents).toEqual([500, 0]);
  });

  it("treats a missing account on a day as zero", () => {
    const s = stackDays([day("d1", { a: 100 })], ["a", "ghost"], "amount");
    expect(s.layers[1].upper).toEqual([100]);
  });
});

describe("sharePercent", () => {
  it("rounds a share and is zero with nothing held", () => {
    expect(sharePercent(1, 3)).toBe(33);
    expect(sharePercent(5, 0)).toBe(0);
    expect(sharePercent(-5, 100)).toBe(0);
  });
});
