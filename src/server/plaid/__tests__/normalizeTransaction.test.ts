import { describe, expect, it } from "vitest";
import { normalizeplaidTransaction } from "../normalizeTransaction";
import { computeFingerprint } from "../../import/computeFingerprint";
import type { PlaidTransactionInfo } from "../adapter";

/**
 * Fixture builder for a realistic PlaidTransactionInfo. `amountCents` is
 * always taken to already be in this app's convention (negative = debit),
 * per the adapter contract — see docs/DESIGN.md §7.6.
 */
function makeTxn(overrides: Partial<PlaidTransactionInfo> = {}): PlaidTransactionInfo {
  return {
    plaidTransactionId: "plaid-txn-1",
    plaidAccountId: "plaid-acc-1",
    amountCents: -1250,
    isoDate: "2026-03-06",
    name: "TARGET T-1234 MINNEAPOLIS MN",
    merchantName: "Target",
    pending: false,
    ...overrides,
  };
}

describe("normalizeplaidTransaction (§7.6)", () => {
  it("passes through a debit (negative amountCents) unchanged, without re-flipping the sign", () => {
    const txn = makeTxn({ amountCents: -4599 });
    const result = normalizeplaidTransaction(txn, "acc1");
    expect(result.amountCents).toBe(-4599);
  });

  it("passes through a credit/deposit (positive amountCents) unchanged, without re-flipping the sign", () => {
    const txn = makeTxn({ amountCents: 200000, name: "PAYROLL DEPOSIT", merchantName: null });
    const result = normalizeplaidTransaction(txn, "acc1");
    expect(result.amountCents).toBe(200000);
  });

  it('maps pending: true to status "pending"', () => {
    const txn = makeTxn({ pending: true });
    const result = normalizeplaidTransaction(txn, "acc1");
    expect(result.status).toBe("pending");
  });

  it('maps pending: false to status "posted"', () => {
    const txn = makeTxn({ pending: false });
    const result = normalizeplaidTransaction(txn, "acc1");
    expect(result.status).toBe("posted");
  });

  it("uses merchantName as rawDescription when present", () => {
    const txn = makeTxn({ merchantName: "Target", name: "TARGET T-1234 MINNEAPOLIS MN" });
    const result = normalizeplaidTransaction(txn, "acc1");
    expect(result.rawDescription).toBe("Target");
  });

  it("falls back to name as rawDescription when merchantName is null", () => {
    const txn = makeTxn({ merchantName: null, name: "TARGET T-1234 MINNEAPOLIS MN" });
    const result = normalizeplaidTransaction(txn, "acc1");
    expect(result.rawDescription).toBe("TARGET T-1234 MINNEAPOLIS MN");
  });

  it("computed fingerprint matches calling computeFingerprint directly with balanceCents: null", () => {
    const txn = makeTxn({
      amountCents: -1250,
      isoDate: "2026-03-06",
      merchantName: "Target",
    });
    const result = normalizeplaidTransaction(txn, "acc1");

    const expected = computeFingerprint({
      accountId: "acc1",
      postedDate: result.postedDate,
      amountCents: -1250,
      normalizedDesc: result.normalizedDesc,
      balanceCents: null,
    });

    expect(result.fingerprint).toBe(expected);
  });

  it("parses isoDate 2026-03-06 into a UTC date matching 2026/2(0-indexed March)/6 exactly", () => {
    const txn = makeTxn({ isoDate: "2026-03-06" });
    const result = normalizeplaidTransaction(txn, "acc1");
    expect(result.postedDate.getUTCFullYear()).toBe(2026);
    expect(result.postedDate.getUTCMonth()).toBe(2); // 0-indexed: March = 2
    expect(result.postedDate.getUTCDate()).toBe(6);
  });

  it("runs rawDescription through normalizeDescription unchanged (normalizedDesc/merchant derived, not reimplemented)", () => {
    const txn = makeTxn({
      merchantName: null,
      name: "123456 POS PURCHASE TARGET T-1234 MINNEAPOLIS MN",
    });
    const result = normalizeplaidTransaction(txn, "acc1");
    // Sanity: noise tokens/terminal id stripped, matching normalizeDescription's
    // documented behavior — proves this function delegates rather than
    // reimplementing its own normalization.
    expect(result.normalizedDesc).not.toMatch(/POS|PURCHASE/);
    expect(result.normalizedDesc).not.toMatch(/^123456/);
    expect(result.merchant).toBeTruthy();
  });
});
