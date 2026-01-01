import { describe, expect, it } from "vitest";
import {
  decimalDollarsToCents,
  toPlaidTransactionInfo,
  type PlaidRawTransaction,
} from "@/server/plaid/adapter";

/**
 * docs/DESIGN.md §7.6: "SIGN CONVENTION ... the single highest-risk line of
 * code in this feature ... needs its own explicit unit tests for both a
 * debit and a credit." Only `decimalDollarsToCents`/`toPlaidTransactionInfo`
 * are tested here — pure functions exported from adapter.ts specifically for
 * this purpose (see their doc comments). `realPlaidAdapter` itself (the
 * network-calling methods) is NEVER exercised by any test, mirroring
 * src/server/ai/__tests__/adapter.test.ts's own "only the pure piece" scope.
 *
 * Before this file existed, every other Plaid test (normalizeTransaction.test.ts,
 * syncTransactions.test.ts) built `PlaidTransactionInfo` fixtures by hand with
 * `amountCents` already in this app's post-flip convention — none of them
 * called the real conversion this file exercises.
 */

function makeRawTransaction(overrides: Partial<PlaidRawTransaction> = {}): PlaidRawTransaction {
  return {
    transaction_id: "plaid-txn-1",
    account_id: "plaid-acc-1",
    amount: 45.99,
    date: "2026-03-06",
    name: "TARGET T-1234 MINNEAPOLIS MN",
    merchant_name: "Target",
    pending: false,
    ...overrides,
  };
}

describe("decimalDollarsToCents (§7.6)", () => {
  it("converts a typical two-decimal dollar amount to cents", () => {
    expect(decimalDollarsToCents(45.99)).toBe(4599);
  });

  it("converts an amount missing its trailing zero (Plaid can omit it, e.g. 5.5 for $5.50)", () => {
    expect(decimalDollarsToCents(5.5)).toBe(550);
  });

  it("converts a whole-dollar amount with no decimal part", () => {
    expect(decimalDollarsToCents(12)).toBe(1200);
  });

  it("converts zero", () => {
    expect(decimalDollarsToCents(0)).toBe(0);
  });

  it("preserves a negative sign (used for Plaid's raw credit convention)", () => {
    expect(decimalDollarsToCents(-2000)).toBe(-200000);
  });
});

describe("toPlaidTransactionInfo (§7.6 sign flip — the single highest-risk line in this feature)", () => {
  it("negates a Plaid DEBIT (positive raw amount) to this app's convention (negative = debit)", () => {
    const raw = makeRawTransaction({ amount: 45.99 });
    const result = toPlaidTransactionInfo(raw);
    expect(result.amountCents).toBe(-4599);
  });

  it("negates a Plaid CREDIT (negative raw amount) to this app's convention (positive = credit)", () => {
    const raw = makeRawTransaction({ amount: -2000.0, name: "PAYROLL DEPOSIT", merchant_name: null });
    const result = toPlaidTransactionInfo(raw);
    expect(result.amountCents).toBe(200000);
  });

  it("passes through the remaining fields unchanged", () => {
    const raw = makeRawTransaction({
      transaction_id: "plaid-txn-42",
      account_id: "plaid-acc-42",
      date: "2026-03-06",
      name: "TARGET T-1234 MINNEAPOLIS MN",
      merchant_name: "Target",
      pending: true,
    });
    const result = toPlaidTransactionInfo(raw);
    expect(result.plaidTransactionId).toBe("plaid-txn-42");
    expect(result.plaidAccountId).toBe("plaid-acc-42");
    expect(result.isoDate).toBe("2026-03-06");
    expect(result.name).toBe("TARGET T-1234 MINNEAPOLIS MN");
    expect(result.merchantName).toBe("Target");
    expect(result.pending).toBe(true);
  });

  it("maps a missing/null merchant_name to null", () => {
    const raw = makeRawTransaction({ merchant_name: null });
    expect(toPlaidTransactionInfo(raw).merchantName).toBeNull();
  });

  it("maps an undefined merchant_name (optional field) to null", () => {
    const raw = makeRawTransaction();
    delete (raw as { merchant_name?: string | null }).merchant_name;
    expect(toPlaidTransactionInfo(raw).merchantName).toBeNull();
  });
});
