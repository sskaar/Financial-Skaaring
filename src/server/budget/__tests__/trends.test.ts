import { describe, expect, it } from "vitest";
import { addMonths, findMovers, groupOptions, monthSeries, monthWindow, type TrendMonth } from "../trends";

const line = (group: string, name: string, plannedCents: number, spentCents: number) => ({
  group,
  line: name,
  plannedCents,
  spentCents,
});
const month = (year: number, m: number, ...lines: ReturnType<typeof line>[]): TrendMonth => ({ year, month: m, lines });

describe("monthWindow", () => {
  it("lists the months ending at the end month, oldest first, across a year boundary", () => {
    expect(monthWindow({ year: 2027, month: 2 }, 4)).toEqual([
      { year: 2026, month: 11 },
      { year: 2026, month: 12 },
      { year: 2027, month: 1 },
      { year: 2027, month: 2 },
    ]);
  });

  it("addMonths moves both ways", () => {
    expect(addMonths({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(addMonths({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
  });
});

describe("monthSeries", () => {
  const months = [
    month(2026, 10, line("Food", "Groceries", 50000, 42000), line("Housing", "Rent", 150000, 150000)),
    month(2026, 12, line("Food", "Groceries", 50000, 18000), line("Food", "Dining", 10000, 7000)),
  ];
  const end = { year: 2026, month: 12 };

  it("sums planned and spent across lines for each month, with zeros for months that do not exist", () => {
    const series = monthSeries(months, end, 3);
    expect(series.map((p) => [p.month, p.plannedCents, p.spentCents])).toEqual([
      [10, 200000, 192000],
      [11, 0, 0],
      [12, 60000, 25000],
    ]);
  });

  it("marks only the end month as in progress", () => {
    expect(monthSeries(months, end, 3).map((p) => p.inProgress)).toEqual([false, false, true]);
  });

  it("narrows to a group, or to one line in a group", () => {
    expect(monthSeries(months, end, 3, { group: "Food" }).map((p) => p.spentCents)).toEqual([42000, 0, 25000]);
    expect(monthSeries(months, end, 3, { group: "Food", line: "Dining" }).map((p) => p.spentCents)).toEqual([0, 0, 7000]);
  });

  it("returns all zeros rather than nothing when there is no data", () => {
    const series = monthSeries([], end, 6);
    expect(series).toHaveLength(6);
    expect(series.every((p) => p.plannedCents === 0 && p.spentCents === 0)).toBe(true);
  });
});

describe("groupOptions", () => {
  it("orders groups by total spend and lists each group's lines once", () => {
    const months = [
      month(2026, 10, line("Food", "Groceries", 1, 100), line("Fun", "Movies", 1, 900)),
      month(2026, 11, line("Food", "Groceries", 1, 100), line("Food", "Dining", 1, 900)),
    ];
    expect(groupOptions(months)).toEqual([
      { name: "Food", lines: ["Dining", "Groceries"] },
      { name: "Fun", lines: ["Movies"] },
    ]);
  });
});

describe("findMovers", () => {
  const current = { year: 2026, month: 12 };

  it("compares the latest complete month with the average of the three before it, never the current month", () => {
    const months = [
      month(2026, 7, line("Food", "Dining", 0, 99999)), // four months before Nov: outside the baseline
      month(2026, 8, line("Food", "Dining", 0, 10000)),
      month(2026, 9, line("Food", "Dining", 0, 20000)),
      month(2026, 10, line("Food", "Dining", 0, 30000)),
      month(2026, 11, line("Food", "Dining", 0, 60000)), // the latest complete month
      month(2026, 12, line("Food", "Dining", 0, 1)), // in progress: ignored
    ];
    const movers = findMovers(months, current);
    expect(movers.month).toEqual({ year: 2026, month: 11 });
    expect(movers.baselineMonths).toBe(3);
    expect(movers.down).toEqual([]);
    expect(movers.up).toEqual([
      { group: "Food", line: "Dining", latestCents: 60000, averageCents: 20000, changeCents: 40000, changePercent: 200 },
    ]);
  });

  it("splits into up and down, largest change first, with percent against the average", () => {
    const months = [
      month(2026, 9, line("A", "Up", 0, 10000), line("A", "Down", 0, 20000), line("A", "Flat", 0, 5000)),
      month(2026, 10, line("A", "Up", 0, 10000), line("A", "Down", 0, 20000), line("A", "Flat", 0, 5000)),
      month(2026, 11, line("A", "Up", 0, 25000), line("A", "Down", 0, 5000), line("A", "Flat", 0, 5200)),
    ];
    const movers = findMovers(months, current);
    expect(movers.baselineMonths).toBe(2);
    expect(movers.up).toEqual([
      { group: "A", line: "Up", latestCents: 25000, averageCents: 10000, changeCents: 15000, changePercent: 150 },
    ]);
    expect(movers.down).toEqual([
      { group: "A", line: "Down", latestCents: 5000, averageCents: 20000, changeCents: -15000, changePercent: -75 },
    ]);
    // Flat moved $2: below the noise floor.
    expect([...movers.up, ...movers.down].some((m) => m.line === "Flat")).toBe(false);
  });

  it("treats a line missing from earlier months as zero there, with no percent", () => {
    const months = [
      month(2026, 10, line("A", "Other", 0, 100)),
      month(2026, 11, line("A", "New", 0, 8000)),
    ];
    const movers = findMovers(months, current);
    expect(movers.up).toEqual([
      { group: "A", line: "New", latestCents: 8000, averageCents: 0, changeCents: 8000, changePercent: null },
    ]);
  });

  it("has nothing to compare without a latest complete month or any earlier month", () => {
    expect(findMovers([], current)).toEqual({ month: null, baselineMonths: 0, up: [], down: [] });
    expect(findMovers([month(2026, 11, line("A", "X", 0, 9000))], current).month).toBeNull();
    expect(findMovers([month(2026, 10, line("A", "X", 0, 9000))], current).month).toBeNull();
  });

  it("limits each list to five", () => {
    const names = ["a", "b", "c", "d", "e", "f", "g"];
    const months = [
      month(2026, 10, ...names.map((n) => line("A", n, 0, 0))),
      month(2026, 11, ...names.map((n, i) => line("A", n, 0, 1000 * (i + 1)))),
    ];
    const movers = findMovers(months, current);
    expect(movers.up).toHaveLength(5);
    expect(movers.up[0].line).toBe("g");
  });
});
