import { describe, expect, it } from "vitest";
import { daysBetween, isLiability, signedBalanceCents, signedBalanceOnDay } from "../balanceMath";
import { formatWealthTick, growthCents, niceRangeAxis, sliceRange } from "../chartAxis";
import type { WealthDay } from "../wealthSeries";

describe("signed balances", () => {
  it("counts a credit or loan as money owed, everything else as money held", () => {
    expect(isLiability({ name: "x", plaidType: "credit" })).toBe(true);
    expect(isLiability({ name: "x", plaidType: "loan" })).toBe(true);
    expect(isLiability({ name: "x", plaidType: "depository" })).toBe(false);
    expect(signedBalanceCents({ name: "x", plaidType: "credit" }, 640)).toBe(-640);
    expect(signedBalanceCents({ name: "x", plaidType: "depository" }, 488311)).toBe(488311);
  });
  it("falls back to the name until Plaid has said what the account is", () => {
    expect(isLiability({ name: "Credit Card - 0304", plaidType: null })).toBe(true);
    expect(isLiability({ name: "Checking - 5925", plaidType: null })).toBe(false);
  });
  it("Plaid's own type wins over the name", () => {
    expect(isLiability({ name: "Credit Union Savings", plaidType: "depository" })).toBe(false);
  });
});

describe("signedBalanceOnDay", () => {
  const txns = [
    { day: "2026-06-11", amountCents: -2000 },
    { day: "2026-06-13", amountCents: 50000 },
    { day: "2026-06-14", amountCents: -1000 },
  ];
  const anchors = [{ day: "2026-06-15", signedCents: 100000 }];
  it("is the anchor on the anchor day", () => {
    expect(signedBalanceOnDay("2026-06-15", anchors, txns)).toBe(100000);
  });
  it("undoes transactions posted after the day", () => {
    expect(signedBalanceOnDay("2026-06-14", anchors, txns)).toBe(100000);
    expect(signedBalanceOnDay("2026-06-13", anchors, txns)).toBe(101000);
    expect(signedBalanceOnDay("2026-06-12", anchors, txns)).toBe(51000);
    expect(signedBalanceOnDay("2026-06-10", anchors, txns)).toBe(53000);
  });
  it("uses the nearest later anchor, so a real snapshot corrects drift", () => {
    const withSnap = [...anchors, { day: "2026-06-13", signedCents: 90000 }];
    expect(signedBalanceOnDay("2026-06-12", withSnap, txns)).toBe(40000);
  });
  it("is null with no anchor on or after the day", () => {
    expect(signedBalanceOnDay("2026-06-16", anchors, txns)).toBeNull();
  });
  it("a card purchase lowers signed worth", () => {
    // owed $50 now (signed -5000); a $30 purchase on the 11th (-3000) means owed $20 on the 10th
    expect(
      signedBalanceOnDay("2026-06-10", [{ day: "2026-06-11", signedCents: -5000 }], [{ day: "2026-06-11", amountCents: -3000 }]),
    ).toBe(-2000);
  });
});

describe("daysBetween", () => {
  it("is inclusive and crosses month ends", () => {
    expect(daysBetween("2026-02-27", "2026-03-02")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(daysBetween("2026-06-15", "2026-06-15")).toEqual(["2026-06-15"]);
  });
});

describe("niceRangeAxis", () => {
  it("hugs the data instead of starting at zero", () => {
    const a = niceRangeAxis(4_800_000, 4_900_000);
    expect(a.minCents).toBeGreaterThan(4_000_000);
    expect(a.minCents).toBeLessThanOrEqual(4_800_000);
    expect(a.maxCents).toBeGreaterThanOrEqual(4_900_000);
    expect(a.ticksCents.length).toBeLessThanOrEqual(6);
  });
  it("never collapses on flat data", () => {
    const a = niceRangeAxis(5_000_000, 5_000_000);
    expect(a.maxCents).toBeGreaterThan(a.minCents);
  });
  it("handles negative values", () => {
    const a = niceRangeAxis(-12_300, 4_500);
    expect(a.minCents).toBeLessThanOrEqual(-12_300);
    expect(a.maxCents).toBeGreaterThanOrEqual(4_500);
  });
  it("labels in full under $10,000 and compact above", () => {
    expect(formatWealthTick(250_000, niceRangeAxis(0, 500_000))).toBe("$2,500");
    expect(formatWealthTick(4_850_000, niceRangeAxis(4_000_000, 5_000_000))).toBe("$48.5K");
  });
});

describe("range helpers", () => {
  const days: WealthDay[] = Array.from({ length: 100 }, (_, i) => ({ day: `d${i}`, netCents: i * 100, byAccount: {} }));
  it("slices to the last N days, or all", () => {
    expect(sliceRange(days, "30d")).toHaveLength(30);
    expect(sliceRange(days, "90d")).toHaveLength(90);
    expect(sliceRange(days, "all")).toHaveLength(100);
    expect(sliceRange(days.slice(0, 5), "30d")).toHaveLength(5);
  });
  it("growth is last minus first", () => {
    expect(growthCents(sliceRange(days, "30d"))).toBe(2900);
    expect(growthCents([])).toBe(0);
  });
});
