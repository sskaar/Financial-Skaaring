import { describe, expect, it } from "vitest";
import { detectRecurring, isCovered, subscriptionSignals, type Charge } from "../recurring";
import { previousRenewalDate } from "../schedule";

const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const TODAY = day(2026, 12, 4);

function charge(desc: string, date: Date, cents: number, merchant: string | null = null): Charge {
  return { normalizedDesc: desc, merchant, postedDate: date, amountCents: cents };
}

describe("detectRecurring cadence", () => {
  it("finds a monthly charge from three on-cadence charges and anchors on the last one", () => {
    const found = detectRecurring(
      [
        charge("NETFLIX", day(2026, 10, 3), 1549, "Netflix"),
        charge("NETFLIX", day(2026, 11, 3), 1549, "Netflix"),
        charge("NETFLIX", day(2026, 12, 3), 1549, "Netflix"),
      ],
      { today: TODAY },
    );
    expect(found).toEqual([
      {
        name: "Netflix",
        pattern: "NETFLIX",
        amountCents: 1549,
        intervalMonths: 1,
        lastChargeDate: day(2026, 12, 3),
        chargeCount: 3,
      },
    ]);
  });

  it("needs three charges for monthly but only two for longer cadences", () => {
    expect(
      detectRecurring([charge("GYM", day(2026, 11, 3), 3000), charge("GYM", day(2026, 12, 3), 3000)], { today: TODAY }),
    ).toEqual([]);
    const quarterly = detectRecurring(
      [charge("PEST CONTROL", day(2026, 6, 10), 9000), charge("PEST CONTROL", day(2026, 9, 8), 9000)],
      { today: TODAY },
    );
    expect(quarterly.map((s) => s.intervalMonths)).toEqual([3]);
  });

  it("recognizes six-month and yearly cadences", () => {
    const semi = detectRecurring(
      [charge("DENTAL", day(2026, 3, 1), 12000), charge("DENTAL", day(2026, 8, 30), 12000)],
      { today: TODAY },
    );
    expect(semi.map((s) => s.intervalMonths)).toEqual([6]);
    const yearly = detectRecurring(
      [charge("ACME INSURANCE", day(2025, 8, 6), 8610), charge("ACME INSURANCE", day(2026, 8, 6), 8610)],
      { today: TODAY },
    );
    expect(yearly.map((s) => s.intervalMonths)).toEqual([12]);
  });

  it("tolerates one irregular gap but not two", () => {
    const oneOff = detectRecurring(
      [
        charge("A", day(2026, 7, 3), 1000),
        charge("A", day(2026, 8, 3), 1000),
        charge("A", day(2026, 9, 3), 1000),
        charge("A", day(2026, 10, 20), 1000),
        charge("A", day(2026, 11, 20), 1000),
      ],
      { today: TODAY },
    );
    expect(oneOff).toHaveLength(1);
    const messy = detectRecurring(
      [
        charge("B", day(2026, 7, 3), 1000),
        charge("B", day(2026, 8, 10), 1000),
        charge("B", day(2026, 9, 25), 1000),
        charge("B", day(2026, 11, 20), 1000),
      ],
      { today: TODAY },
    );
    expect(messy).toEqual([]);
  });

  it("does not treat frequent visits as monthly", () => {
    const weekly = [1, 8, 15, 22, 29].map((d) => charge("GROCER", day(2026, 11, d), 4500));
    expect(detectRecurring(weekly, { today: TODAY })).toEqual([]);
  });

  it("counts two charges on one day as one occurrence", () => {
    const found = detectRecurring(
      [
        charge("DUP", day(2026, 11, 3), 1000),
        charge("DUP", day(2026, 11, 3), 1000),
        charge("DUP", day(2026, 12, 3), 1000),
      ],
      { today: TODAY },
    );
    expect(found).toEqual([]);
  });
});

describe("detectRecurring amounts", () => {
  it("allows a monthly amount to vary by up to 10% of the median", () => {
    const within = detectRecurring(
      [
        charge("POWER", day(2026, 10, 5), 10000),
        charge("POWER", day(2026, 11, 5), 10900),
        charge("POWER", day(2026, 12, 5), 9100),
      ],
      { today: day(2026, 12, 6) },
    );
    expect(within).toHaveLength(1);
    expect(within[0].amountCents).toBe(9100);
    const beyond = detectRecurring(
      [
        charge("POWER", day(2026, 10, 5), 10000),
        charge("POWER", day(2026, 11, 5), 11500),
        charge("POWER", day(2026, 12, 5), 9000),
      ],
      { today: day(2026, 12, 6) },
    );
    expect(beyond).toEqual([]);
  });

  it("requires identical amounts for longer cadences", () => {
    const found = detectRecurring(
      [charge("INSURE", day(2026, 3, 1), 20000), charge("INSURE", day(2026, 8, 30), 20100)],
      { today: TODAY },
    );
    expect(found).toEqual([]);
  });

  it("ignores credits", () => {
    const found = detectRecurring(
      [charge("REFUND", day(2026, 10, 3), -500), charge("REFUND", day(2026, 11, 3), -500), charge("REFUND", day(2026, 12, 3), -500)],
      { today: TODAY },
    );
    expect(found).toEqual([]);
  });
});

describe("detectRecurring exclusions", () => {
  const monthly = [
    charge("SPOTIFY USA", day(2026, 10, 3), 1199),
    charge("SPOTIFY USA", day(2026, 11, 3), 1199),
    charge("SPOTIFY USA", day(2026, 12, 3), 1199),
  ];

  it("skips a charge already covered by a tracked subscription's statement text or name", () => {
    expect(detectRecurring(monthly, { today: TODAY, tracked: [{ name: "Music", matchPattern: "spotify" }] })).toEqual([]);
    expect(detectRecurring(monthly, { today: TODAY, tracked: [{ name: "Spotify", matchPattern: null }] })).toEqual([]);
    expect(detectRecurring(monthly, { today: TODAY, tracked: [{ name: "Hulu", matchPattern: "HULU" }] })).toHaveLength(1);
  });

  it("skips dismissed patterns", () => {
    expect(detectRecurring(monthly, { today: TODAY, dismissed: new Set(["SPOTIFY USA"]) })).toEqual([]);
  });

  it("skips a subscription that appears to have ended", () => {
    expect(detectRecurring(monthly, { today: day(2027, 3, 1) })).toEqual([]);
    expect(detectRecurring(monthly, { today: day(2027, 1, 10) })).toHaveLength(1);
  });

  it("falls back to the description when there is no merchant, and orders newest first", () => {
    const older = [9, 10, 11].map((m) => charge("OLDER CO", day(2026, m, 1), 500));
    const found = detectRecurring([...older, ...monthly], { today: TODAY });
    expect(found.map((s) => s.name)).toEqual(["SPOTIFY USA", "OLDER CO"]);
  });
});

describe("isCovered", () => {
  it("ignores very short names so they cannot swallow unrelated charges", () => {
    expect(isCovered("RING SECURITY", [{ name: "Ad", matchPattern: null }])).toBe(false);
  });
});

describe("previousRenewalDate", () => {
  it("is null before the anchor and the latest renewal on or before today after it", () => {
    expect(previousRenewalDate(day(2026, 12, 20), 1, TODAY)).toBeNull();
    expect(previousRenewalDate(day(2026, 8, 6), 12, TODAY)).toEqual(day(2026, 8, 6));
    expect(previousRenewalDate(day(2026, 8, 6), 1, TODAY)).toEqual(day(2026, 12, 6) > TODAY ? day(2026, 11, 6) : day(2026, 12, 6));
    expect(previousRenewalDate(day(2026, 12, 4), 1, TODAY)).toEqual(TODAY);
  });

  it("keeps the anchor's day of month across short months", () => {
    expect(previousRenewalDate(day(2026, 1, 31), 1, day(2026, 3, 15))).toEqual(day(2026, 2, 28));
  });
});

describe("subscriptionSignals", () => {
  const sub = { amountCents: 1000, intervalMonths: 1, anchorDate: day(2026, 8, 3) };

  it("reports no signals when the latest charge matches the amount and renewal", () => {
    expect(subscriptionSignals(sub, { postedDate: day(2026, 12, 3), amountCents: 1000 }, TODAY)).toEqual({
      priceChange: null,
      missingCharge: false,
    });
  });

  it("flags a price change with the new amount", () => {
    expect(subscriptionSignals(sub, { postedDate: day(2026, 12, 3), amountCents: 1200 }, TODAY).priceChange).toEqual({
      newAmountCents: 1200,
    });
  });

  it("flags a missing charge only once the renewal is more than 5 days past", () => {
    const stale = { postedDate: day(2026, 11, 3), amountCents: 1000 };
    // Renewal Dec 3, only 1 day ago: not yet.
    expect(subscriptionSignals(sub, stale, TODAY).missingCharge).toBe(false);
    // Renewal Dec 3, 6 days ago: flagged.
    expect(subscriptionSignals(sub, stale, day(2026, 12, 9)).missingCharge).toBe(true);
    // Exactly 5 days: still within the grace period.
    expect(subscriptionSignals(sub, stale, day(2026, 12, 8)).missingCharge).toBe(false);
  });

  it("accepts a charge that posted a few days before the renewal date", () => {
    expect(
      subscriptionSignals(sub, { postedDate: day(2026, 11, 30), amountCents: 1000 }, day(2026, 12, 20)).missingCharge,
    ).toBe(false);
  });

  it("flags a past renewal with no charge at all, but not a future anchor", () => {
    expect(subscriptionSignals(sub, null, TODAY).missingCharge).toBe(false);
    expect(subscriptionSignals(sub, null, day(2026, 12, 20)).missingCharge).toBe(true);
    expect(
      subscriptionSignals({ ...sub, anchorDate: day(2027, 1, 1) }, null, day(2026, 12, 20)).missingCharge,
    ).toBe(false);
  });
});
