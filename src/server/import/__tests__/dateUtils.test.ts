import { describe, expect, it } from "vitest";
import {
  addUTCDays,
  currentDateInChicago,
  currentYearMonthInChicago,
  daysBetweenUTC,
  formatDateYYYYMMDD,
  getMonthDateRange,
  lastDayOfMonth,
  nextCalendarMonth,
  shiftDateToMonth,
} from "../dateUtils";

describe("daysBetweenUTC / addUTCDays (±5-day window support)", () => {
  it("computes whole-day differences independent of host timezone", () => {
    const a = new Date(Date.UTC(2026, 7, 1));
    const b = new Date(Date.UTC(2026, 7, 6));
    expect(daysBetweenUTC(a, b)).toBe(5);
  });

  it("addUTCDays(+5) then diffing back gives exactly 5", () => {
    const start = new Date(Date.UTC(2026, 7, 1));
    const end = addUTCDays(start, 5);
    expect(formatDateYYYYMMDD(end)).toBe("2026-08-06");
    expect(daysBetweenUTC(start, end)).toBe(5);
  });

  it("addUTCDays(-5) moves backward across a month boundary", () => {
    const start = new Date(Date.UTC(2026, 2, 2));
    const end = addUTCDays(start, -5);
    expect(formatDateYYYYMMDD(end)).toBe("2026-02-25");
  });
});

describe("getMonthDateRange (docs/DESIGN.md §10.2 month-window helper)", () => {
  it("returns the half-open [start, end) range for a mid-year month", () => {
    const { start, end } = getMonthDateRange(2026, 8);
    expect(formatDateYYYYMMDD(start)).toBe("2026-08-01");
    expect(formatDateYYYYMMDD(end)).toBe("2026-09-01");
  });

  it("rolls December's end over into January of the following year", () => {
    const { start, end } = getMonthDateRange(2026, 12);
    expect(formatDateYYYYMMDD(start)).toBe("2026-12-01");
    expect(formatDateYYYYMMDD(end)).toBe("2027-01-01");
  });

  it("handles February in a leap year", () => {
    const { start, end } = getMonthDateRange(2028, 2); // 2028 is a leap year
    expect(formatDateYYYYMMDD(start)).toBe("2028-02-01");
    expect(formatDateYYYYMMDD(end)).toBe("2028-03-01");
  });

  it("rejects an out-of-range month", () => {
    expect(() => getMonthDateRange(2026, 0)).toThrow();
    expect(() => getMonthDateRange(2026, 13)).toThrow();
  });
});

describe("nextCalendarMonth", () => {
  it("increments the month within the same year", () => {
    expect(nextCalendarMonth(2026, 8)).toEqual({ year: 2026, month: 9 });
  });

  it("rolls December over into January of the next year", () => {
    expect(nextCalendarMonth(2026, 12)).toEqual({ year: 2027, month: 1 });
  });

  it("rejects an out-of-range month", () => {
    expect(() => nextCalendarMonth(2026, 13)).toThrow();
  });
});

describe("shiftDateToMonth (Income.expectedDate roll-forward)", () => {
  it("keeps the same day-of-month when the target month has enough days", () => {
    const date = new Date(Date.UTC(2026, 7, 15)); // Aug 15
    const shifted = shiftDateToMonth(date, 2026, 9);
    expect(formatDateYYYYMMDD(shifted)).toBe("2026-09-15");
  });

  it("clamps Jan 31 to Feb 28 in a non-leap year", () => {
    const date = new Date(Date.UTC(2026, 0, 31)); // Jan 31, 2026 (not a leap year)
    const shifted = shiftDateToMonth(date, 2026, 2);
    expect(formatDateYYYYMMDD(shifted)).toBe("2026-02-28");
  });

  it("clamps Jan 31 to Feb 29 in a leap year", () => {
    const date = new Date(Date.UTC(2028, 0, 31)); // Jan 31, 2028 (leap year)
    const shifted = shiftDateToMonth(date, 2028, 2);
    expect(formatDateYYYYMMDD(shifted)).toBe("2028-02-29");
  });

  it("can shift across a year boundary", () => {
    const date = new Date(Date.UTC(2026, 11, 15)); // Dec 15, 2026
    const shifted = shiftDateToMonth(date, 2027, 1);
    expect(formatDateYYYYMMDD(shifted)).toBe("2027-01-15");
  });
});

describe("currentYearMonthInChicago (Phase 6, /settings — mirrors prisma/seed.ts's private helper)", () => {
  it("resolves a UTC instant to America/Chicago's calendar date, not UTC's", () => {
    // 2026-01-01T04:30:00Z is still 2025-12-31 evening in America/Chicago
    // (UTC-6 in January, no DST) — a host-TZ-naive `new Date().getUTC*()`
    // read would wrongly say January.
    const { year, month } = currentYearMonthInChicago(new Date("2026-01-01T04:30:00Z"));
    expect({ year, month }).toEqual({ year: 2025, month: 12 });
  });

  it("agrees with UTC once it's safely past midnight Chicago time", () => {
    const { year, month } = currentYearMonthInChicago(new Date("2026-08-07T18:00:00Z"));
    expect({ year, month }).toEqual({ year: 2026, month: 8 });
  });
});

describe("lastDayOfMonth", () => {
  it("returns 31 for a 31-day month", () => {
    expect(lastDayOfMonth(2026, 8)).toBe(31);
  });

  it("returns 28 for February in a non-leap year", () => {
    expect(lastDayOfMonth(2026, 2)).toBe(28);
  });

  it("returns 29 for February in a leap year", () => {
    expect(lastDayOfMonth(2028, 2)).toBe(29);
  });

  it("rejects an out-of-range month", () => {
    expect(() => lastDayOfMonth(2026, 0)).toThrow();
    expect(() => lastDayOfMonth(2026, 13)).toThrow();
  });
});

describe("currentDateInChicago (Phase 6 dashboard month-progress indicator)", () => {
  it("resolves a UTC instant to America/Chicago's calendar date, not UTC's", () => {
    // Same instant as the currentYearMonthInChicago test above: still
    // 2025-12-31 evening in America/Chicago (UTC-6 in January, no DST).
    const { year, month, day } = currentDateInChicago(new Date("2026-01-01T04:30:00Z"));
    expect({ year, month, day }).toEqual({ year: 2025, month: 12, day: 31 });
  });

  it("agrees with UTC once it's safely past midnight Chicago time", () => {
    const { year, month, day } = currentDateInChicago(new Date("2026-08-07T18:00:00Z"));
    expect({ year, month, day }).toEqual({ year: 2026, month: 8, day: 7 });
  });
});
