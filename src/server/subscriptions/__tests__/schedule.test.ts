import { describe, expect, it } from "vitest";
import { daysUntil, monthlyEquivalentCents, nextRenewalDate, renewalDate, yearlyCents } from "../schedule";

const d = (y: number, m: number, day: number) => new Date(Date.UTC(y, m - 1, day));

describe("renewalDate", () => {
  it("steps whole months from the anchor", () => {
    expect(renewalDate(d(2026, 11, 14), 1, 3)).toEqual(d(2027, 2, 14));
    expect(renewalDate(d(2026, 11, 14), 12, 2)).toEqual(d(2028, 11, 14));
  });

  it("clamps to a short month without drifting afterwards", () => {
    const anchor = d(2027, 1, 31);
    expect(renewalDate(anchor, 1, 1)).toEqual(d(2027, 2, 28));
    expect(renewalDate(anchor, 1, 2)).toEqual(d(2027, 3, 31));
    expect(renewalDate(d(2027, 2, 28), 12, 1)).toEqual(d(2028, 2, 28));
    expect(renewalDate(d(2028, 2, 29), 12, 1)).toEqual(d(2029, 2, 28));
    expect(renewalDate(d(2028, 2, 29), 12, 4)).toEqual(d(2032, 2, 29));
  });
});

describe("nextRenewalDate", () => {
  it("is the anchor itself while it is still ahead", () => {
    expect(nextRenewalDate(d(2026, 12, 20), 12, d(2026, 11, 21))).toEqual(d(2026, 12, 20));
  });

  it("keeps a charge dated today as upcoming", () => {
    expect(nextRenewalDate(d(2026, 11, 21), 1, d(2026, 11, 21))).toEqual(d(2026, 11, 21));
  });

  it("rolls a past anchor forward to the next occurrence", () => {
    expect(nextRenewalDate(d(2026, 1, 10), 1, d(2026, 11, 21))).toEqual(d(2026, 12, 10));
    expect(nextRenewalDate(d(2025, 11, 20), 12, d(2026, 11, 21))).toEqual(d(2027, 11, 20));
    expect(nextRenewalDate(d(2025, 11, 22), 12, d(2026, 11, 21))).toEqual(d(2026, 11, 22));
    expect(nextRenewalDate(d(2026, 2, 1), 3, d(2026, 11, 21))).toEqual(d(2027, 2, 1));
  });

  it("handles a 31st anchor against short months", () => {
    expect(nextRenewalDate(d(2026, 1, 31), 1, d(2026, 2, 10))).toEqual(d(2026, 2, 28));
    expect(nextRenewalDate(d(2026, 1, 31), 1, d(2026, 3, 1))).toEqual(d(2026, 3, 31));
  });

  it("works far from the anchor", () => {
    expect(nextRenewalDate(d(2020, 6, 15), 6, d(2026, 11, 21))).toEqual(d(2026, 12, 15));
  });
});

describe("cost math", () => {
  it("expresses any interval per month and per year in whole cents", () => {
    expect(monthlyEquivalentCents(8610, 12)).toBe(718);
    expect(monthlyEquivalentCents(1599, 1)).toBe(1599);
    expect(yearlyCents(8610, 12)).toBe(8610);
    expect(yearlyCents(1599, 1)).toBe(19188);
    expect(yearlyCents(4500, 3)).toBe(18000);
  });
});

describe("daysUntil", () => {
  it("counts whole days", () => {
    expect(daysUntil(d(2026, 12, 14), d(2026, 11, 21))).toBe(23);
    expect(daysUntil(d(2026, 11, 21), d(2026, 11, 21))).toBe(0);
  });
});
