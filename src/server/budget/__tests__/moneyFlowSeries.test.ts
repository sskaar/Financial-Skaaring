import { describe, expect, it } from "vitest";
import {
  cumulativeFlow,
  dayFromPosition,
  formatAxisTick,
  formatDollarsWhole,
  formatMoneyCents,
  niceAxis,
  type MoneyFlowDay,
} from "@/server/budget/moneyFlowSeries";

const day = (d: number, inCents = 0, outCents = 0): MoneyFlowDay => ({ day: d, inCents, outCents });

describe("cumulativeFlow", () => {
  it("keeps running totals: in steps up on paydays, out climbs as you spend", () => {
    const points = cumulativeFlow([day(1, 0, 1000), day(2, 200000, 500), day(3, 0, 2500)], 3);

    expect(points).toEqual([
      { day: 1, inCents: 0, outCents: 1000 },
      { day: 2, inCents: 200000, outCents: 1500 },
      { day: 3, inCents: 200000, outCents: 4000 },
    ]);
  });

  it("stops at the last day with data (days after today are the future)", () => {
    const points = cumulativeFlow([day(1, 100, 0), day(2, 100, 0), day(3, 100, 0)], 2);

    expect(points.map((p) => p.day)).toEqual([1, 2]);
    expect(points[1].inCents).toBe(200);
  });

  it("sorts by day, so input order never matters", () => {
    const points = cumulativeFlow([day(3, 0, 30), day(1, 0, 10), day(2, 0, 20)], 3);

    expect(points.map((p) => p.outCents)).toEqual([10, 30, 60]);
  });

  it("lets the running out-total fall when a refund exceeds a day's spending", () => {
    const points = cumulativeFlow([day(1, 0, 5000), day(2, 0, -2000)], 2);

    expect(points.map((p) => p.outCents)).toEqual([5000, 3000]);
  });

  it("is empty when there are no days", () => {
    expect(cumulativeFlow([], 10)).toEqual([]);
  });
});

describe("niceAxis", () => {
  it("rounds up to a clean maximum, using the smallest 1, 2 or 5 x a power-of-ten step that needs at most five", () => {
    expect(niceAxis(427018)).toEqual({ maxCents: 500000, stepCents: 100000, ticksCents: [0, 100000, 200000, 300000, 400000, 500000] });
    expect(niceAxis(80103).stepCents).toBe(20000); // $801 -> $200 steps
    expect(niceAxis(80103).maxCents).toBe(100000);
  });

  it("always covers the data and starts at zero", () => {
    for (const cents of [1, 99, 100, 5000, 123456, 987654, 5_000_000]) {
      const axis = niceAxis(cents);
      expect(axis.maxCents).toBeGreaterThanOrEqual(cents);
      expect(axis.ticksCents[0]).toBe(0);
      expect(axis.ticksCents.at(-1)).toBe(axis.maxCents);
      // Every tick is a whole number of cents and an exact multiple of the step.
      for (const t of axis.ticksCents) {
        expect(Number.isInteger(t)).toBe(true);
        expect(t % axis.stepCents).toBe(0);
      }
    }
  });

  it("does not produce a crowded axis (no more than 6 ticks)", () => {
    for (const cents of [1234, 98765, 740000, 2_345_678]) {
      expect(niceAxis(cents).ticksCents.length).toBeLessThanOrEqual(6);
    }
  });

  it("gives an empty month a sensible axis rather than a zero-height one", () => {
    const axis = niceAxis(0);
    expect(axis.maxCents).toBeGreaterThan(0);
    expect(axis.ticksCents.length).toBeGreaterThan(1);
  });
});

describe("axis and amount formatting", () => {
  it("labels ticks in full while the axis stays under $10,000", () => {
    expect(formatAxisTick(0, 500000)).toBe("$0");
    expect(formatAxisTick(200000, 500000)).toBe("$2,000");
    expect(formatAxisTick(900000, 999999)).toBe("$9,000");
  });

  it("switches the WHOLE axis to compact once it reaches $10,000", () => {
    expect(formatAxisTick(0, 1_500_000)).toBe("$0K");
    expect(formatAxisTick(500_000, 1_500_000)).toBe("$5K");
    expect(formatAxisTick(1_500_000, 1_500_000)).toBe("$15K");
  });

  it("formats exact and whole-dollar amounts for tooltips and end labels", () => {
    expect(formatMoneyCents(427018)).toBe("$4,270.18");
    expect(formatMoneyCents(5)).toBe("$0.05");
    expect(formatDollarsWhole(427018)).toBe("$4,270");
    expect(formatDollarsWhole(80103)).toBe("$801");
  });
});

describe("dayFromPosition", () => {
  it("maps the left edge to day 1 and the right edge to the last day of the month", () => {
    expect(dayFromPosition(0, 30, 30)).toBe(1);
    expect(dayFromPosition(1, 30, 30)).toBe(30);
  });

  it("snaps to the nearest day", () => {
    expect(dayFromPosition(0.5, 31, 31)).toBe(16); // the middle of a 31-day month
    expect(dayFromPosition(0.26, 31, 31)).toBe(9); // 0.26 * 30 = 7.8 -> day 9
  });

  it("never goes past the last day with data (today), nor before day 1", () => {
    expect(dayFromPosition(1, 30, 14)).toBe(14);
    expect(dayFromPosition(0.9, 30, 14)).toBe(14);
    expect(dayFromPosition(-0.4, 30, 14)).toBe(1);
    expect(dayFromPosition(1.7, 30, 30)).toBe(30);
  });

  it("copes with a month where only day 1 has happened", () => {
    expect(dayFromPosition(0.8, 30, 1)).toBe(1);
  });
});
