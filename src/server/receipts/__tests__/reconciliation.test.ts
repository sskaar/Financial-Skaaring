import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { addUTCDays } from "@/server/import/dateUtils";
import type {
  fuzzyMerchantMatch as FuzzyMerchantMatchFn,
  isAmountWithinTipBand as IsAmountWithinTipBandFn,
  manuallyLinkReceipt as ManuallyLinkReceiptFn,
  reconcileReceipt as ReconcileReceiptFn,
} from "../reconciliation";

/**
 * docs/DESIGN.md §8.1 step 4 — the now-RESOLVED matching rule (§15 item 6):
 * amount (exact, or up to 25% higher for a tip written in after printing),
 * date (±3-day window), and merchant (fuzzy match). Single confident match
 * -> reconciled; zero or multiple candidates -> unmatched.
 *
 * `prisma`/the module under test are imported dynamically inside beforeAll
 * (not static top-of-file imports) for the same DATABASE_URL-ordering reason
 * as every other DB-backed test file in this repo — src/server/db.ts reads
 * process.env.DATABASE_URL at module-evaluation time.
 */

let prisma: PrismaClient;
let reconcileReceipt: typeof ReconcileReceiptFn;
let manuallyLinkReceipt: typeof ManuallyLinkReceiptFn;
let isAmountWithinTipBand: typeof IsAmountWithinTipBandFn;
let fuzzyMerchantMatch: typeof FuzzyMerchantMatchFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ reconcileReceipt, manuallyLinkReceipt, isAmountWithinTipBand, fuzzyMerchantMatch } = await import(
    "../reconciliation"
  ));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ---- fixtures ---------------------------------------------------------

let seq = 11000;

/**
 * Every merchant/pattern string below embeds a random per-test token so
 * parallel test files sharing the one physical SQLite database (see
 * vitest.global-setup.ts) can never collide on the same row — the known
 * Phase 3 test-infra gotcha this phase's task explicitly calls out.
 */
function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

async function makeAccount() {
  seq += 1;
  return prisma.account.create({
    data: { name: `Reconcile Test Account ${seq}` },
  });
}

async function makeImportBatch(accountId: string) {
  return prisma.importBatch.create({
    data: {
      accountId,
      fileName: "reconcile-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
}

async function makeTransaction(opts: {
  accountId: string;
  importBatchId: string;
  amountCents: number;
  postedDate: Date;
  merchant: string;
}) {
  seq += 1;
  return prisma.transaction.create({
    data: {
      accountId: opts.accountId,
      importBatchId: opts.importBatchId,
      postedDate: opts.postedDate,
      rawDescription: opts.merchant,
      normalizedDesc: opts.merchant,
      merchant: opts.merchant,
      amountCents: opts.amountCents,
      status: "posted",
      fingerprint: `reconcile-fp-${seq}-${randomToken()}`,
    },
  });
}

async function makeReceipt(opts: {
  merchant: string | null;
  purchaseDate: Date | null;
  totalCents: number | null;
}) {
  seq += 1;
  return prisma.receipt.create({
    data: {
      imagePath: `reconcile-test-${seq}-${randomToken()}.jpg`,
      merchant: opts.merchant,
      purchaseDate: opts.purchaseDate,
      totalCents: opts.totalCents,
      status: "extracted",
    },
  });
}

// ---- pure helper tests --------------------------------------------------

describe("isAmountWithinTipBand (§8.1 step 4's 25% tip allowance, exact integer boundary)", () => {
  it("matches an exact amount", () => {
    expect(isAmountWithinTipBand(-10000, 10000)).toBe(true);
  });

  it("matches 15% and 20% higher", () => {
    expect(isAmountWithinTipBand(-11500, 10000)).toBe(true);
    expect(isAmountWithinTipBand(-12000, 10000)).toBe(true);
  });

  it("matches exactly at the 25% boundary", () => {
    expect(isAmountWithinTipBand(-12500, 10000)).toBe(true);
  });

  it("does not match just 1 cent over the 25% boundary", () => {
    expect(isAmountWithinTipBand(-12501, 10000)).toBe(false);
  });

  it("does not match 30%+ higher", () => {
    expect(isAmountWithinTipBand(-13000, 10000)).toBe(false);
  });

  it("does not match an amount lower than the receipt total", () => {
    expect(isAmountWithinTipBand(-9999, 10000)).toBe(false);
  });
});

describe("fuzzyMerchantMatch (§8.1 step 4 merchant heuristic)", () => {
  it("matches when one normalized string contains the other", () => {
    expect(fuzzyMerchantMatch("GROCER 123 MAIN ST", "GROCER")).toBe(true);
    expect(fuzzyMerchantMatch("GROCER", "GROCER 123 MAIN ST SAN DIEGO CA")).toBe(true);
  });

  it("matches via a shared token of at least 4 characters when neither fully contains the other", () => {
    expect(fuzzyMerchantMatch("TARGET STORE T1234", "TARGET 5678 MINNEAPOLIS MN")).toBe(true);
  });

  it("does not match unrelated merchants", () => {
    expect(fuzzyMerchantMatch("GROCER GROCERY", "TARGET STORE")).toBe(false);
  });

  it("does not match unrelated merchants that merely share a generic retail-category word", () => {
    // Regression test: a naive >=4-char shared-token check would treat these
    // as matches purely because of WHOLESALE/STORE/PHARMACY/GAS-STATION/
    // ELECTRONICS/CLOTHING being common to both sides, even though the
    // merchants are unrelated businesses. See GENERIC_MERCHANT_STOPWORDS in
    // ../reconciliation.ts.
    expect(fuzzyMerchantMatch("COSTCO WHOLESALE", "BULK CLUB WHOLESALE")).toBe(false);
    expect(fuzzyMerchantMatch("TARGET STORE T-1234", "WALMART STORE #5678")).toBe(false);
    expect(fuzzyMerchantMatch("CVS PHARMACY #123", "WALGREENS PHARMACY #456")).toBe(false);
    expect(fuzzyMerchantMatch("SHELL GAS STATION", "CHEVRON GAS STATION")).toBe(false);
    expect(fuzzyMerchantMatch("BEST BUY ELECTRONICS", "GAMESTOP ELECTRONICS")).toBe(false);
    expect(fuzzyMerchantMatch("OLD NAVY CLOTHING STORE", "GAP CLOTHING STORE")).toBe(false);
  });

  it("does not match when either merchant is null", () => {
    expect(fuzzyMerchantMatch(null, "GROCER")).toBe(false);
    expect(fuzzyMerchantMatch("GROCER", null)).toBe(false);
  });
});

// ---- reconcileReceipt integration tests ----------------------------------

describe("reconcileReceipt", () => {
  it("exact amount, same date, matching merchant -> reconciled to that one transaction", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `GROCER${randomToken()}`;
    const purchaseDate = new Date("2026-08-01T00:00:00Z");

    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -8643,
      postedDate: purchaseDate,
      merchant,
    });
    const receipt = await makeReceipt({ merchant, purchaseDate, totalCents: 8643 });

    const result = await reconcileReceipt(receipt.id);

    expect(result).toEqual({ status: "reconciled", transactionId: transaction.id });

    const persisted = await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(persisted.status).toBe("reconciled");
    expect(persisted.transactionId).toBe(transaction.id);
  });

  it("reconciles when the transaction amount is 20% higher than the receipt total (tip added after printing)", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `TIPSTORE${randomToken()}`;
    const purchaseDate = new Date("2026-08-05T00:00:00Z");

    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -12000, // $100 receipt + 20% tip = $120
      postedDate: purchaseDate,
      merchant,
    });
    const receipt = await makeReceipt({ merchant, purchaseDate, totalCents: 10000 });

    const result = await reconcileReceipt(receipt.id);
    expect(result.status).toBe("reconciled");
    expect(result.transactionId).toBe(transaction.id);
  });

  it("does not reconcile when the transaction amount is 30% higher than the receipt total", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `TIPSTOREHIGH${randomToken()}`;
    const purchaseDate = new Date("2026-08-05T00:00:00Z");

    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -13000, // $100 receipt + 30% is beyond the 25% band
      postedDate: purchaseDate,
      merchant,
    });
    const receipt = await makeReceipt({ merchant, purchaseDate, totalCents: 10000 });

    const result = await reconcileReceipt(receipt.id);
    expect(result).toEqual({ status: "unmatched", transactionId: null });
  });

  it("a transaction exactly 3 days apart matches", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `WINDOWOK${randomToken()}`;
    const purchaseDate = new Date("2026-08-10T00:00:00Z");

    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -2000,
      postedDate: addUTCDays(purchaseDate, 3),
      merchant,
    });
    const receipt = await makeReceipt({ merchant, purchaseDate, totalCents: 2000 });

    const result = await reconcileReceipt(receipt.id);
    expect(result.status).toBe("reconciled");
    expect(result.transactionId).toBe(transaction.id);
  });

  it("a transaction 4 days apart does not match (outside the ±3-day window)", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `WINDOWBAD${randomToken()}`;
    const purchaseDate = new Date("2026-08-10T00:00:00Z");

    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -2000,
      postedDate: addUTCDays(purchaseDate, 4),
      merchant,
    });
    const receipt = await makeReceipt({ merchant, purchaseDate, totalCents: 2000 });

    const result = await reconcileReceipt(receipt.id);
    expect(result).toEqual({ status: "unmatched", transactionId: null });
  });

  it("zero candidate transactions -> unmatched", async () => {
    const receipt = await makeReceipt({
      merchant: `LONELY${randomToken()}`,
      purchaseDate: new Date("2026-08-01T00:00:00Z"),
      totalCents: 4321,
    });

    const result = await reconcileReceipt(receipt.id);
    expect(result).toEqual({ status: "unmatched", transactionId: null });
  });

  it("two equally-plausible candidate transactions -> unmatched, not an arbitrary pick", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `DUPSTORE${randomToken()}`;
    const purchaseDate = new Date("2026-08-01T00:00:00Z");

    await makeTransaction({ accountId: account.id, importBatchId: batch.id, amountCents: -5000, postedDate: purchaseDate, merchant });
    await makeTransaction({ accountId: account.id, importBatchId: batch.id, amountCents: -5000, postedDate: purchaseDate, merchant });
    const receipt = await makeReceipt({ merchant, purchaseDate, totalCents: 5000 });

    const result = await reconcileReceipt(receipt.id);
    expect(result).toEqual({ status: "unmatched", transactionId: null });
  });

  it("a receipt missing merchant/purchaseDate/total cannot be reconciled -> unmatched, not guessed", async () => {
    const receipt = await makeReceipt({ merchant: null, purchaseDate: null, totalCents: null });
    const result = await reconcileReceipt(receipt.id);
    expect(result).toEqual({ status: "unmatched", transactionId: null });
  });

  it("does not auto-reconcile to an unrelated merchant that only shares a generic category word (e.g. WHOLESALE)", async () => {
    // End-to-end regression test for the false-positive found during
    // verification: a Costco transaction and an unrelated Bulk Club
    // receipt with the identical amount and date used to reconcile purely
    // because both merchant strings contain the generic word "WHOLESALE".
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    // Two DISTINCT random tokens: this test's whole point is that the two
    // merchant strings share nothing meaningful besides the generic word
    // WHOLESALE, so they must not also accidentally share a token with each
    // other (that would just reintroduce the bug this test guards against).
    // Each token still keeps this test's rows from colliding with unrelated
    // concurrently-running test files' rows in the shared vitest DB.
    const txnToken = randomToken();
    const receiptToken = randomToken();
    const purchaseDate = new Date("2026-08-01T00:00:00Z");

    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -5000,
      postedDate: purchaseDate,
      merchant: `COSTCO WHOLESALE #445 ${txnToken}`,
    });
    const receipt = await makeReceipt({
      merchant: `BULK CLUB WHOLESALE ${receiptToken}`,
      purchaseDate,
      totalCents: 5000,
    });

    const result = await reconcileReceipt(receipt.id);
    expect(result).toEqual({ status: "unmatched", transactionId: null });
  });

  it("excludes a transaction already reconciled to a different receipt from candidacy", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `CLAIMED${randomToken()}`;
    const purchaseDate = new Date("2026-08-01T00:00:00Z");

    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -1500,
      postedDate: purchaseDate,
      merchant,
    });
    const firstReceipt = await makeReceipt({ merchant, purchaseDate, totalCents: 1500 });
    await reconcileReceipt(firstReceipt.id);

    const secondReceipt = await makeReceipt({ merchant, purchaseDate, totalCents: 1500 });
    const result = await reconcileReceipt(secondReceipt.id);

    expect(result).toEqual({ status: "unmatched", transactionId: null });
    // The first receipt's link is untouched.
    const persistedFirst = await prisma.receipt.findUniqueOrThrow({ where: { id: firstReceipt.id } });
    expect(persistedFirst.transactionId).toBe(transaction.id);
  });
});

describe("manuallyLinkReceipt (Review Queue manual-linking action)", () => {
  it("links a receipt to a transaction and sets status reconciled", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -999,
      postedDate: new Date("2026-08-01T00:00:00Z"),
      merchant: `MANUAL${randomToken()}`,
    });
    const receipt = await makeReceipt({ merchant: null, purchaseDate: null, totalCents: null });

    await manuallyLinkReceipt(receipt.id, transaction.id);

    const persisted = await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(persisted.status).toBe("reconciled");
    expect(persisted.transactionId).toBe(transaction.id);
  });

  it("throws rather than stealing a transaction already linked to a different receipt", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -999,
      postedDate: new Date("2026-08-01T00:00:00Z"),
      merchant: `MANUAL2${randomToken()}`,
    });
    const receiptA = await makeReceipt({ merchant: null, purchaseDate: null, totalCents: null });
    const receiptB = await makeReceipt({ merchant: null, purchaseDate: null, totalCents: null });

    await manuallyLinkReceipt(receiptA.id, transaction.id);
    await expect(manuallyLinkReceipt(receiptB.id, transaction.id)).rejects.toThrow();
  });
});
