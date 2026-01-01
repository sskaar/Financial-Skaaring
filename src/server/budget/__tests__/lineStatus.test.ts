import { describe, expect, it } from "vitest";
import { getLineStatus } from "../lineStatus";

describe("getLineStatus (docs/DESIGN.md Phase 6 polish — pacing-aware status)", () => {
  it("is 'good' when spending is at or under the ideal pace for today's date", () => {
    // Day 10 of a 30-day month = 1/3 of the way through; spending exactly
    // 1/3 of the plan is right on pace, not ahead of it.
    expect(
      getLineStatus({ spentCents: 10_000, plannedCents: 30_000, dayOfMonth: 10, daysInMonth: 30 }),
    ).toBe("good");
    expect(
      getLineStatus({ spentCents: 5_000, plannedCents: 30_000, dayOfMonth: 10, daysInMonth: 30 }),
    ).toBe("good");
  });

  it("is 'caution' when ahead of pace but the plan isn't exceeded yet", () => {
    // Day 10 of 30 = ideal spend is $100 of a $300 plan; $250 spent is well
    // ahead of pace but still under the $300 total.
    expect(
      getLineStatus({ spentCents: 25_000, plannedCents: 30_000, dayOfMonth: 10, daysInMonth: 30 }),
    ).toBe("caution");
  });

  it("is 'over' once spentCents exceeds plannedCents, regardless of pace", () => {
    expect(
      getLineStatus({ spentCents: 30_001, plannedCents: 30_000, dayOfMonth: 1, daysInMonth: 30 }),
    ).toBe("over");
    // Even on day 1 (0% through the month), exceeding the total plan is "over".
    expect(
      getLineStatus({ spentCents: 100, plannedCents: 50, dayOfMonth: 1, daysInMonth: 31 }),
    ).toBe("over");
  });

  it("treats a $0-planned line as 'over' the instant anything is spent, else 'good'", () => {
    expect(
      getLineStatus({ spentCents: 0, plannedCents: 0, dayOfMonth: 15, daysInMonth: 30 }),
    ).toBe("good");
    expect(
      getLineStatus({ spentCents: 1, plannedCents: 0, dayOfMonth: 15, daysInMonth: 30 }),
    ).toBe("over");
  });

  it("treats the last day of the month as 100% pace (spending up to the full plan is still 'good')", () => {
    expect(
      getLineStatus({ spentCents: 30_000, plannedCents: 30_000, dayOfMonth: 30, daysInMonth: 30 }),
    ).toBe("good");
  });

  it("treats day 0 / not-yet-started as 0% pace (any spending at all is at least 'caution')", () => {
    expect(
      getLineStatus({ spentCents: 1, plannedCents: 30_000, dayOfMonth: 0, daysInMonth: 30 }),
    ).toBe("caution");
    expect(
      getLineStatus({ spentCents: 0, plannedCents: 30_000, dayOfMonth: 0, daysInMonth: 30 }),
    ).toBe("good");
  });
});
