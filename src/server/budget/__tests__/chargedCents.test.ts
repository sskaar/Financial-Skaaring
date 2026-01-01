import { describe, expect, it } from "vitest";
import { chargedCents, spendCents } from "@/server/budget/chargedCents";

describe("chargedCents (§10.2: charge minus recoup)", () => {
  it("is the full charge when nothing was recouped", () => {
    expect(chargedCents({ amountCents: -51100, recoupCents: 0 })).toBe(51100);
  });

  it("subtracts the recoup: $511 out, $300 back -> $211 charged", () => {
    expect(chargedCents({ amountCents: -51100, recoupCents: 30000 })).toBe(21100);
  });

  it("a recoup equal to the charge leaves nothing charged", () => {
    expect(chargedCents({ amountCents: -51100, recoupCents: 51100 })).toBe(0);
  });

  it("never goes negative, even if a bad row holds a recoup larger than the charge", () => {
    expect(chargedCents({ amountCents: -1000, recoupCents: 5000 })).toBe(0);
  });

  it("ignores a negative recoup rather than inflating the charge", () => {
    expect(chargedCents({ amountCents: -1000, recoupCents: -300 })).toBe(1000);
  });

  it("works on the absolute value, as the spending math always has", () => {
    expect(chargedCents({ amountCents: 1000, recoupCents: 0 })).toBe(1000);
  });
});

describe("spendCents (signed contribution to a line's spend)", () => {
  it("a debit adds its charge, net of any recoup", () => {
    expect(spendCents({ amountCents: -51100, recoupCents: 30000 })).toBe(21100);
  });

  it("a credit subtracts: a $35 reversed fee is money back, not $35 more spending", () => {
    expect(spendCents({ amountCents: 3500, recoupCents: 0 })).toBe(-3500);
  });

  it("a zero amount contributes nothing (and is not -0)", () => {
    expect(Object.is(spendCents({ amountCents: 0, recoupCents: 0 }), 0)).toBe(true);
  });
});
