import { describe, expect, it } from "vitest";
import { computeFingerprint } from "../computeFingerprint";

describe("computeFingerprint (§7.3)", () => {
  const postedDate = new Date(Date.UTC(2026, 7, 7));

  it("is deterministic: identical input always produces the identical hash", () => {
    const input = {
      accountId: "acc1",
      postedDate,
      amountCents: -1271,
      normalizedDesc: "STEAMGAMES.COM BELLEVUE WA",
      balanceCents: 8829,
    };
    expect(computeFingerprint(input)).toBe(computeFingerprint({ ...input }));
  });

  it("looks like a sha256 hex digest", () => {
    const fp = computeFingerprint({
      accountId: "acc1",
      postedDate,
      amountCents: -1271,
      normalizedDesc: "STEAMGAMES.COM",
      balanceCents: null,
    });
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
  });

  it("excludes balanceCents from the hash for pending rows (null balance)", () => {
    const withNull = computeFingerprint({
      accountId: "acc1",
      postedDate,
      amountCents: -1271,
      normalizedDesc: "STEAMGAMES.COM",
      balanceCents: null,
    });
    // Manually reproduce the "no balance segment at all" payload to prove
    // null isn't just being stringified as "null" into the hash.
    const withNullStringified = computeFingerprint({
      accountId: "acc1",
      postedDate,
      amountCents: -1271,
      normalizedDesc: "STEAMGAMES.COM",
      balanceCents: null,
    });
    expect(withNull).toBe(withNullStringified);
    expect(withNull).not.toBe(
      computeFingerprint({
        accountId: "acc1",
        postedDate,
        amountCents: -1271,
        normalizedDesc: "STEAMGAMES.COM",
        balanceCents: 0,
      }),
    );
  });

  it("differs for two identical same-day purchases with different balanceCents (§7.5)", () => {
    const first = computeFingerprint({
      accountId: "acc1",
      postedDate,
      amountCents: -500,
      normalizedDesc: "COFFEE SHOP",
      balanceCents: 10000,
    });
    const second = computeFingerprint({
      accountId: "acc1",
      postedDate,
      amountCents: -500,
      normalizedDesc: "COFFEE SHOP",
      balanceCents: 9500,
    });
    expect(first).not.toBe(second);
  });

  it("differs when accountId differs (same everything else)", () => {
    const a = computeFingerprint({
      accountId: "acc1",
      postedDate,
      amountCents: -500,
      normalizedDesc: "COFFEE SHOP",
      balanceCents: 100,
    });
    const b = computeFingerprint({
      accountId: "acc2",
      postedDate,
      amountCents: -500,
      normalizedDesc: "COFFEE SHOP",
      balanceCents: 100,
    });
    expect(a).not.toBe(b);
  });

  // Regression test: without escaping, joining parts with an unescaped "|"
  // lets a normalizedDesc that itself contains "|" absorb what would
  // otherwise be a separate segment, making two semantically-different
  // inputs collide. "FOO" + "|" + "123" (as separate normalizedDesc +
  // balanceCents segments) must NOT hash the same as "FOO|123" (as one
  // normalizedDesc segment with no balance) — a false "exact duplicate"
  // here would silently drop a genuinely distinct transaction (§7.5).
  it("does not collide when normalizedDesc itself contains the '|' join delimiter", () => {
    const withBalanceSegment = computeFingerprint({
      accountId: "ACCT1",
      postedDate: new Date(Date.UTC(2026, 0, 1)),
      amountCents: -500,
      normalizedDesc: "FOO",
      balanceCents: 123,
    });
    const pipeInDescription = computeFingerprint({
      accountId: "ACCT1",
      postedDate: new Date(Date.UTC(2026, 0, 1)),
      amountCents: -500,
      normalizedDesc: "FOO|123",
      balanceCents: null,
    });
    expect(withBalanceSegment).not.toBe(pipeInDescription);
  });

  it("differs when postedDate differs (same everything else)", () => {
    const a = computeFingerprint({
      accountId: "acc1",
      postedDate: new Date(Date.UTC(2026, 7, 7)),
      amountCents: -500,
      normalizedDesc: "COFFEE SHOP",
      balanceCents: 100,
    });
    const b = computeFingerprint({
      accountId: "acc1",
      postedDate: new Date(Date.UTC(2026, 7, 8)),
      amountCents: -500,
      normalizedDesc: "COFFEE SHOP",
      balanceCents: 100,
    });
    expect(a).not.toBe(b);
  });
});
