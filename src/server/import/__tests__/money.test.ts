import { describe, expect, it } from "vitest";
import { formatCentsAsCurrencyString, parseMoneyToCents } from "../money";

describe("parseMoneyToCents", () => {
  it("parses the §5 debit example exactly (-$12.71 -> -1271)", () => {
    expect(parseMoneyToCents("-$12.71")).toBe(-1271);
  });

  it("parses the §5 credit example exactly ($100.00 -> 10000)", () => {
    expect(parseMoneyToCents("$100.00")).toBe(10000);
  });

  it("parses comma-grouped thousands exactly", () => {
    expect(parseMoneyToCents("$1,234.56")).toBe(123456);
  });

  it("parses a bare, unsigned amount with no leading $", () => {
    expect(parseMoneyToCents("42.00")).toBe(4200);
  });

  it("parses zero", () => {
    expect(parseMoneyToCents("$0.00")).toBe(0);
  });

  it("rejects malformed currency strings", () => {
    expect(() => parseMoneyToCents("")).toThrow();
    expect(() => parseMoneyToCents("abc")).toThrow();
    expect(() => parseMoneyToCents("$--1.00")).toThrow();
    expect(() => parseMoneyToCents("$1.2")).toThrow(); // needs 2 decimal digits when present
  });

  it("never produces a non-integer result", () => {
    const samples = ["-$12.71", "$100.00", "$1,234.56", "$0.01", "-$0.01"];
    for (const s of samples) {
      expect(Number.isInteger(parseMoneyToCents(s))).toBe(true);
    }
  });
});

describe("formatCentsAsCurrencyString / parseMoneyToCents round-trip (§7.5 fuzz test)", () => {
  it("round-trips a broad range of hand-picked cent amounts exactly", () => {
    const samples = [0, 1, -1, 71, -1271, 10000, 999999, -999999, 100, -100, 5000000];
    for (const cents of samples) {
      const formatted = formatCentsAsCurrencyString(cents);
      const roundTripped = parseMoneyToCents(formatted);
      expect(roundTripped).toBe(cents);
    }
  });

  it("round-trips 1000 pseudo-random cent amounts with no floating-point drift", () => {
    // Deterministic PRNG (mulberry32) so this test is reproducible, per
    // CLAUDE.md's determinism rule — a flaky fuzz test is worse than none.
    let seed = 0x2f6e2b1;
    function nextRandom(): number {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    for (let i = 0; i < 1000; i++) {
      const magnitude = Math.floor(nextRandom() * 10_000_000); // up to $100,000.00
      const sign = nextRandom() < 0.5 ? -1 : 1;
      const cents = magnitude === 0 ? 0 : sign * magnitude;

      const formatted = formatCentsAsCurrencyString(cents);
      const roundTripped = parseMoneyToCents(formatted);
      expect(roundTripped).toBe(cents);
    }
  });
});
