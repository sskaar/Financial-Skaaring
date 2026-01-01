import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as TransfersModule from "@/server/categorization/transfers";
import type { categorizeNewTransactions as CategorizeNewTransactionsFn } from "@/server/categorization/categorizeNewTransactions";
import type * as ReviewQueueModule from "@/server/categorization/reviewQueue";
import type { suggestIncomeMatches as SuggestIncomeMatchesFn } from "@/server/budget/income";

/**
 * Savings->checking transfers and card payments are neither spending nor income.
 * The pairing rule is deliberately strict (equal+opposite, different accounts,
 * close in time, TRANSFER/PAYMENT on BOTH legs) so a coincidence is never hidden.
 */

let prisma: PrismaClient;
let transfers: typeof TransfersModule;
let categorizeNewTransactions: typeof CategorizeNewTransactionsFn;
let reviewQueue: typeof ReviewQueueModule;
let suggestIncomeMatches: typeof SuggestIncomeMatchesFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  transfers = await import("@/server/categorization/transfers");
  ({ categorizeNewTransactions } = await import("@/server/categorization/categorizeNewTransactions"));
  reviewQueue = await import("@/server/categorization/reviewQueue");
  ({ suggestIncomeMatches } = await import("@/server/budget/income"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

const day = (n: number) => new Date(Date.UTC(2026, 9, n)); // October 2026

function candidate(
  id: string,
  accountId: string,
  amountCents: number,
  postedDate: Date,
  normalizedDesc: string,
) {
  return { id, accountId, amountCents, postedDate, normalizedDesc };
}

describe("findTransferPairs (pure)", () => {
  it("pairs a savings withdrawal with the matching checking deposit", () => {
    const pairs = transfers.findTransferPairs([
      candidate("d", "savings", -500000, day(27), "MOBILE BANKING TRANSFER WITHDRAWAL 5925"),
      candidate("c", "checking", 500000, day(27), "MOBILE BANKING TRANSFER DEPOSIT 7833"),
    ]);
    expect(pairs).toEqual([{ debitId: "d", creditId: "c" }]);
  });

  it("pairs a bank debit with the card's PAYMENT THANK YOU credit a few days later", () => {
    const pairs = transfers.findTransferPairs([
      candidate("d", "savings", -3563, day(1), "MOBILE BANKING PAYMENT TO CREDIT CARD"),
      candidate("c", "card", 3563, day(4), "MOBILE PAYMENT THANK YOU"),
    ]);
    expect(pairs).toEqual([{ debitId: "d", creditId: "c" }]);
  });

  it("pairs Abbreviated bank wording: INTERNET XFR TO CHECKG / INTERNET XFR FRM CHECKG", () => {
    const pairs = transfers.findTransferPairs([
      candidate("d", "savings", -500000, day(28), "INTERNET XFR TO CHECKG X2148 FOR INITIAL CHECKING"),
      candidate("c", "checking", 500000, day(28), "INTERNET XFR FRM CHECKG X3882 FOR INITIAL CHECKING"),
    ]);
    expect(pairs).toEqual([{ debitId: "d", creditId: "c" }]);
  });

  it("recognizes the other common abbreviations (TRF, TFR) but only as whole words", () => {
    expect(
      transfers.findTransferPairs([
        candidate("d", "a", -1000, day(5), "ONLINE TRF TO SAVINGS"),
        candidate("c", "b", 1000, day(5), "ONLINE TFR FROM CHECKING"),
      ]),
    ).toHaveLength(1);
    // "TRF" inside another word is not transfer wording.
    expect(
      transfers.findTransferPairs([
        candidate("d", "a", -1000, day(5), "STRFRY GRILL"),
        candidate("c", "b", 1000, day(5), "ATRFB REFUND"),
      ]),
    ).toEqual([]);
  });

  it("still needs the wording on BOTH legs: an XFR on one side and a plain purchase on the other is not a transfer", () => {
    expect(
      transfers.findTransferPairs([
        candidate("d", "a", -5000, day(5), "INTERNET XFR TO CHECKG"),
        candidate("c", "b", 5000, day(5), "PAYROLL DEPOSIT"),
      ]),
    ).toEqual([]);
  });

  it("does not pair legs in the same account", () => {
    const pairs = transfers.findTransferPairs([
      candidate("d", "checking", -1000, day(5), "ONLINE TRANSFER OUT"),
      candidate("c", "checking", 1000, day(5), "ONLINE TRANSFER IN"),
    ]);
    expect(pairs).toEqual([]);
  });

  it("does not pair amounts that differ, even by a cent", () => {
    expect(
      transfers.findTransferPairs([
        candidate("d", "a", -50000, day(5), "TRANSFER OUT"),
        candidate("c", "b", 50001, day(5), "TRANSFER IN"),
      ]),
    ).toEqual([]);
  });

  it("does not pair legs more than the window apart", () => {
    expect(
      transfers.findTransferPairs([
        candidate("d", "a", -50000, day(1), "TRANSFER OUT"),
        candidate("c", "b", 50000, day(7), "TRANSFER IN"), // 6 days
      ]),
    ).toEqual([]);
    expect(
      transfers.findTransferPairs([
        candidate("d", "a", -50000, day(1), "TRANSFER OUT"),
        candidate("c", "b", 50000, day(6), "TRANSFER IN"), // 5 days: edge, still pairs
      ]),
    ).toHaveLength(1);
  });

  it("requires the transfer/payment wording on BOTH legs, so a coincidence is not swallowed", () => {
    // A $20 Target purchase and a $20 Zelle repayment in different accounts.
    expect(
      transfers.findTransferPairs([
        candidate("d", "a", -2000, day(5), "TARGET 00012345"),
        candidate("c", "b", 2000, day(5), "ZELLE PAYMENT FROM FRIEND"),
      ]),
    ).toEqual([]);
    // One leg missing the wording is not enough either.
    expect(
      transfers.findTransferPairs([
        candidate("d", "a", -2000, day(5), "TRANSFER TO SAVINGS"),
        candidate("c", "b", 2000, day(5), "DEPOSIT"),
      ]),
    ).toEqual([]);
  });

  it("does not let one credit pair with two equal debits; the closest debit wins", () => {
    const pairs = transfers.findTransferPairs([
      candidate("d-far", "a", -10000, day(1), "TRANSFER OUT"),
      candidate("d-near", "a", -10000, day(4), "TRANSFER OUT"),
      candidate("c", "b", 10000, day(4), "TRANSFER IN"),
    ]);
    // Earliest debit is processed first and takes the credit; the other stays unpaired.
    expect(pairs).toHaveLength(1);
    expect(pairs[0].creditId).toBe("c");
  });

  it("pairs two equal transfers on different days to their own mates", () => {
    const pairs = transfers.findTransferPairs([
      candidate("d1", "a", -500000, day(1), "TRANSFER WITHDRAWAL"),
      candidate("c1", "b", 500000, day(1), "TRANSFER DEPOSIT"),
      candidate("d2", "a", -500000, day(21), "TRANSFER WITHDRAWAL"),
      candidate("c2", "b", 500000, day(21), "TRANSFER DEPOSIT"),
    ]);
    expect(pairs).toEqual([
      { debitId: "d1", creditId: "c1" },
      { debitId: "d2", creditId: "c2" },
    ]);
  });
});

let seq = 0;
function token(): string {
  seq += 1;
  return `${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function makeAccount(label: string) {
  return prisma.account.create({
    data: { name: `${label} ${token()}` },
  });
}

async function makeBatch(accountId: string) {
  return prisma.importBatch.create({
    data: { accountId, fileName: "transfer-fixture", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
  });
}

async function makeTx(opts: {
  accountId: string;
  amountCents: number;
  postedDate: Date;
  desc: string;
  categorizedBy?: string | null;
  reviewed?: boolean;
  excludedFromBudget?: boolean;
}) {
  const batch = await makeBatch(opts.accountId);
  const t = token();
  return prisma.transaction.create({
    data: {
      accountId: opts.accountId,
      importBatchId: batch.id,
      postedDate: opts.postedDate,
      rawDescription: opts.desc,
      normalizedDesc: opts.desc,
      amountCents: opts.amountCents,
      status: "posted",
      fingerprint: `transfer-fp-${t}`,
      categorizedBy: opts.categorizedBy ?? null,
      reviewed: opts.reviewed ?? false,
      excludedFromBudget: opts.excludedFromBudget ?? false,
    },
  });
}

const read = (id: string) => prisma.transaction.findUniqueOrThrow({ where: { id } });

// Distinct, large amounts per test so a leftover row from another test in the
// shared test database can never become a pairing candidate here.
let amountSeq = 7_000_000;
const nextAmount = () => (amountSeq += 13_337);

describe("markTransferPairs", () => {
  it("records both legs as reviewed transfers with no category, and reports the pair count", async () => {
    const savings = await makeAccount("Savings");
    const checking = await makeAccount("Checking");
    const amount = nextAmount();
    const out = await makeTx({ accountId: savings.id, amountCents: -amount, postedDate: day(27), desc: "MOBILE BANKING TRANSFER WITHDRAWAL 5925" });
    const into = await makeTx({ accountId: checking.id, amountCents: amount, postedDate: day(27), desc: "MOBILE BANKING TRANSFER DEPOSIT 7833" });

    expect(await transfers.markTransferPairs()).toBeGreaterThanOrEqual(1);

    for (const id of [out.id, into.id]) {
      const row = await read(id);
      expect(row.categorizedBy).toBe("transfer");
      expect(row.reviewed).toBe(true);
      expect(row.budgetLineId).toBeNull();
    }
  });

  it("takes the checking leg back from 'deposit' (it was marked a deposit before its mate arrived)", async () => {
    const savings = await makeAccount("Savings");
    const checking = await makeAccount("Checking");
    const amount = nextAmount();
    await makeTx({ accountId: savings.id, amountCents: -amount, postedDate: day(3), desc: "MOBILE BANKING TRANSFER WITHDRAWAL 5925" });
    const mislabeled = await makeTx({
      accountId: checking.id,
      amountCents: amount,
      postedDate: day(3),
      desc: "MOBILE BANKING TRANSFER DEPOSIT 7833",
      categorizedBy: "deposit",
      reviewed: true,
    });

    await transfers.markTransferPairs();

    expect((await read(mislabeled.id)).categorizedBy).toBe("transfer");
  });

  it("never touches a leg the household categorized or excluded themselves", async () => {
    const savings = await makeAccount("Savings");
    const checking = await makeAccount("Checking");
    const amount = nextAmount();
    const userLeg = await makeTx({
      accountId: savings.id,
      amountCents: -amount,
      postedDate: day(9),
      desc: "MOBILE BANKING TRANSFER WITHDRAWAL 5925",
      categorizedBy: "user",
      reviewed: true,
    });
    const mate = await makeTx({ accountId: checking.id, amountCents: amount, postedDate: day(9), desc: "MOBILE BANKING TRANSFER DEPOSIT 7833" });

    const amount2 = nextAmount();
    const excludedLeg = await makeTx({
      accountId: savings.id,
      amountCents: -amount2,
      postedDate: day(10),
      desc: "MOBILE BANKING TRANSFER WITHDRAWAL 5925",
      excludedFromBudget: true,
    });
    const mate2 = await makeTx({ accountId: checking.id, amountCents: amount2, postedDate: day(10), desc: "MOBILE BANKING TRANSFER DEPOSIT 7833" });

    await transfers.markTransferPairs();

    expect((await read(userLeg.id)).categorizedBy).toBe("user");
    expect((await read(mate.id)).categorizedBy).not.toBe("transfer"); // its partner was a user decision, so no pair
    expect((await read(excludedLeg.id)).categorizedBy).not.toBe("transfer");
    expect((await read(mate2.id)).categorizedBy).not.toBe("transfer");
  });

  it("leaves a lone transfer leg (the other account isn't connected) in review as real money out", async () => {
    const savings = await makeAccount("Savings");
    const amount = nextAmount();
    const lone = await makeTx({ accountId: savings.id, amountCents: -amount, postedDate: day(12), desc: "MOBILE BANKING TRANSFER WITHDRAWAL 9999" });

    await transfers.markTransferPairs();

    const row = await read(lone.id);
    expect(row.categorizedBy).not.toBe("transfer");
    expect(row.reviewed).toBe(false);
  });

  it("pairs a savings-to-checking XFR across two accounts and takes the checking side back from 'deposit'", async () => {
    const savings = await makeAccount("07-SAVINGS");
    const checking = await makeAccount("029-CHECKING");
    const amount = nextAmount();
    const out = await makeTx({ accountId: savings.id, amountCents: -amount, postedDate: day(28), desc: "INTERNET XFR TO CHECKG X2148 FOR INITIAL CHECKING", categorizedBy: "ai" });
    const into = await makeTx({ accountId: checking.id, amountCents: amount, postedDate: day(28), desc: "INTERNET XFR FRM CHECKG X3882 FOR INITIAL CHECKING", categorizedBy: "deposit", reviewed: true });

    await transfers.markTransferPairs();

    for (const id of [out.id, into.id]) {
      const row = await read(id);
      expect(row.categorizedBy).toBe("transfer");
      expect(row.reviewed).toBe(true);
    }
    expect((await reviewQueue.listPendingReview()).some((t) => t.id === out.id)).toBe(false);
  });

  it("is idempotent", async () => {
    await transfers.markTransferPairs();
    expect(await transfers.markTransferPairs()).toBe(0);
  });
});

describe("downstream behavior", () => {
  it("categorizeNewTransactions pairs a new withdrawal with an existing deposit and never sends either to the categorizer", async () => {
    const savings = await makeAccount("Savings");
    const checking = await makeAccount("Checking");
    const amount = nextAmount();
    const into = await makeTx({ accountId: checking.id, amountCents: amount, postedDate: day(15), desc: "MOBILE BANKING TRANSFER DEPOSIT 7833", categorizedBy: "deposit", reviewed: true });
    const out = await makeTx({ accountId: savings.id, amountCents: -amount, postedDate: day(15), desc: "MOBILE BANKING TRANSFER WITHDRAWAL 5925" });

    await categorizeNewTransactions([out.id, into.id]);

    // "transfer" provenance (not "ai"/"deposit") proves neither went through the categorizer.
    expect((await read(out.id)).categorizedBy).toBe("transfer");
    expect((await read(into.id)).categorizedBy).toBe("transfer");
    expect((await reviewQueue.listPendingReview()).some((t) => t.id === out.id)).toBe(false);
  });

  it("a transfer never shows in the pending queue or the auto-sorted list; both legs appear in listTransfers", async () => {
    const savings = await makeAccount("Savings");
    const checking = await makeAccount("Checking");
    const amount = nextAmount();
    const out = await makeTx({ accountId: savings.id, amountCents: -amount, postedDate: day(16), desc: "MOBILE BANKING TRANSFER WITHDRAWAL 5925" });
    const into = await makeTx({ accountId: checking.id, amountCents: amount, postedDate: day(16), desc: "MOBILE BANKING TRANSFER DEPOSIT 7833" });
    await transfers.markTransferPairs();

    const pending = (await reviewQueue.listPendingReview()).map((t) => t.id);
    const autoSorted = (await reviewQueue.listAutoSorted()).map((t) => t.id);
    const listed = (await transfers.listTransfers()).map((t) => t.id);

    for (const id of [out.id, into.id]) {
      expect(pending).not.toContain(id);
      expect(autoSorted).not.toContain(id);
      expect(listed).toContain(id);
    }
  });

  it("the deposit leg of a transfer is never offered as a paycheck, even when it equals the expected pay exactly", async () => {
    const savings = await makeAccount("Savings");
    const checking = await makeAccount("Checking");
    const expectedDate = new Date("2026-04-08T00:00:00Z");
    const amount = nextAmount();
    const month = await prisma.budgetMonth.create({ data: { year: 16000 + seq++, month: 4, status: "draft" } });
    await prisma.income.create({
      data: { budgetMonthId: month.id, source: "Paycheck", expectedCents: amount, expectedDate },
    });
    await makeTx({ accountId: savings.id, amountCents: -amount, postedDate: new Date("2026-04-05T00:00:00Z"), desc: "MOBILE BANKING TRANSFER WITHDRAWAL 5925" });
    await makeTx({ accountId: checking.id, amountCents: amount, postedDate: new Date("2026-04-05T00:00:00Z"), desc: "MOBILE BANKING TRANSFER DEPOSIT 7833" });
    await transfers.markTransferPairs();

    expect(await suggestIncomeMatches(month.id)).toHaveLength(0);
  });
});
