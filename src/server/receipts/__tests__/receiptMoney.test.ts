import { describe, expect, it } from "vitest";
import { parseReceiptMoneyToCents } from "../receiptMoney";

/**
 * docs/DESIGN.md §8.1 step 2 / CLAUDE.md golden rule 2 — the AI returns each
 * receipt amount as a decimal string, and this is OUR deterministic parser
 * that turns it into integer cents (never AI arithmetic). Mirrors
 * src/server/import/__tests__/money.test.ts's rigor and fuzz-testing style.
 */
describe("parseReceiptMoneyToCents", () => {
  it("parses simple decimal strings exactly", () => {
    expect(parseReceiptMoneyToCents("12.99")).toBe(1299);
    expect(parseReceiptMoneyToCents("0.00")).toBe(0);
    expect(parseReceiptMoneyToCents("0.01")).toBe(1);
  });

  it("parses a bare whole-dollar amount with no decimal point", () => {
    expect(parseReceiptMoneyToCents("5")).toBe(500);
  });

  it("parses comma-grouped thousands, matching src/server/import/money.ts's convention", () => {
    expect(parseReceiptMoneyToCents("1,234.56")).toBe(123456);
  });

  it("parses a negative decimal string (e.g. a coupon/discount line item)", () => {
    expect(parseReceiptMoneyToCents("-1.50")).toBe(-150);
  });

  it("returns null for a null input — a legitimately absent field (e.g. no tip line)", () => {
    expect(parseReceiptMoneyToCents(null)).toBeNull();
  });

  it("returns null for an empty/whitespace string rather than throwing", () => {
    expect(parseReceiptMoneyToCents("")).toBeNull();
    expect(parseReceiptMoneyToCents("   ")).toBeNull();
  });

  it("returns null (never throws) for an unparseable AI-returned string — untrusted external input", () => {
    expect(parseReceiptMoneyToCents("N/A")).toBeNull();
    expect(parseReceiptMoneyToCents("twelve dollars")).toBeNull();
    expect(parseReceiptMoneyToCents("$--1.00")).toBeNull();
  });

  it("never produces a non-integer result", () => {
    const samples = ["12.99", "1,234.56", "0.01", "-0.01", "100.00"];
    for (const s of samples) {
      expect(Number.isInteger(parseReceiptMoneyToCents(s))).toBe(true);
    }
  });

  it("fuzzes 1000 pseudo-random decimal strings with no floating-point drift", () => {
    // Deterministic PRNG (mulberry32), same approach as
    // src/server/import/__tests__/money.test.ts's fuzz test, for reproducibility
    // (CLAUDE.md's determinism rule).
    let seed = 0x9f3c1a7;
    function nextRandom(): number {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    for (let i = 0; i < 1000; i++) {
      const dollars = Math.floor(nextRandom() * 100_000);
      const cents = Math.floor(nextRandom() * 100);
      const decimalString = `${dollars}.${String(cents).padStart(2, "0")}`;
      const expectedCents = dollars * 100 + cents;
      expect(parseReceiptMoneyToCents(decimalString)).toBe(expectedCents);
    }
  });
});
