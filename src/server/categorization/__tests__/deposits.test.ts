import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as DepositsModule from "@/server/categorization/deposits";
import type { categorizeNewTransactions as CategorizeNewTransactionsFn } from "@/server/categorization/categorizeNewTransactions";
import type * as ReviewQueueModule from "@/server/categorization/reviewQueue";

/**
 * Deposits (credits) are not spending and must never sit in the Review Queue:
 * with no spending category to pick, they could not even be accepted there.
 */

let prisma: PrismaClient;
let deposits: typeof DepositsModule;
let categorizeNewTransactions: typeof CategorizeNewTransactionsFn;
let reviewQueue: typeof ReviewQueueModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  deposits = await import("@/server/categorization/deposits");
  ({ categorizeNewTransactions } = await import("@/server/categorization/categorizeNewTransactions"));
  reviewQueue = await import("@/server/categorization/reviewQueue");
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 0;
function token(): string {
  seq += 1;
  return `${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function makeFixtures() {
  const account = await prisma.account.create({
    data: { name: `Deposit Test Account ${token()}` },
  });
  const batch = await prisma.importBatch.create({
    data: {
      accountId: account.id,
      fileName: "deposit-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
  return { account, batch };
}

async function makeTransaction(
  fixtures: Awaited<ReturnType<typeof makeFixtures>>,
  opts: {
    amountCents: number;
    postedDate?: Date;
    reviewed?: boolean;
    categorizedBy?: string | null;
    budgetLineId?: string | null;
    excludedFromBudget?: boolean;
  },
) {
  const t = token();
  return prisma.transaction.create({
    data: {
      accountId: fixtures.account.id,
      importBatchId: fixtures.batch.id,
      postedDate: opts.postedDate ?? new Date("2026-08-01T00:00:00Z"),
      rawDescription: `ELECTRONIC DEPOSIT TEST ${t}`,
      normalizedDesc: `ELECTRONIC DEPOSIT TEST ${t}`,
      amountCents: opts.amountCents,
      status: "posted",
      fingerprint: `deposit-fp-${t}`,
      reviewed: opts.reviewed ?? false,
      categorizedBy: opts.categorizedBy ?? null,
      budgetLineId: opts.budgetLineId ?? null,
      excludedFromBudget: opts.excludedFromBudget ?? false,
    },
  });
}

async function makeBudgetLine() {
  const month = await prisma.budgetMonth.create({
    // Below every other file's synthetic years: buildValidCategoryChoices (adapter.test.ts)
    // treats the highest year as the "latest" month, so this must never be the highest.
    data: { year: 15000 + seq++, month: 1, status: "draft" },
  });
  const group = await prisma.budgetGroup.create({
    data: { budgetMonthId: month.id, name: "Deposit Test Group" },
  });
  return prisma.budgetLine.create({ data: { groupId: group.id, name: "Deposit Test Line" } });
}

describe("isDeposit", () => {
  it("is true only for money coming in", () => {
    expect(deposits.isDeposit({ amountCents: 200821 })).toBe(true);
    expect(deposits.isDeposit({ amountCents: -1 })).toBe(false);
    expect(deposits.isDeposit({ amountCents: 0 })).toBe(false);
  });
});

describe("categorizeNewTransactions on a deposit", () => {
  it("records it as a reviewed deposit with no budget line, without sending it to the AI categorizer", async () => {
    const f = await makeFixtures();
    const paycheck = await makeTransaction(f, { amountCents: 200821 });

    await categorizeNewTransactions([paycheck.id]);

    const after = await prisma.transaction.findUniqueOrThrow({ where: { id: paycheck.id } });
    // "deposit" provenance (not "ai") proves the categorizer never ran for it.
    expect(after.categorizedBy).toBe("deposit");
    expect(after.reviewed).toBe(true);
    expect(after.budgetLineId).toBeNull();
    expect(after.itemCategoryId).toBeNull();
  });

  it("a deposit never appears in the pending Review Queue", async () => {
    const f = await makeFixtures();
    const paycheck = await makeTransaction(f, { amountCents: 202821 });
    await categorizeNewTransactions([paycheck.id]);

    const pending = await reviewQueue.listPendingReview();
    expect(pending.some((t) => t.id === paycheck.id)).toBe(false);
  });
});

describe("backfillDeposits", () => {
  it("moves stuck, uncategorized credits out of review, and leaves everything else alone", async () => {
    const f = await makeFixtures();
    const line = await makeBudgetLine();
    const stuck = await makeTransaction(f, { amountCents: 200821, categorizedBy: "ai" });
    const alreadyCategorized = await makeTransaction(f, {
      amountCents: 3500,
      reviewed: true,
      categorizedBy: "user",
      budgetLineId: line.id,
    });
    const debit = await makeTransaction(f, { amountCents: -1500 });
    const excluded = await makeTransaction(f, { amountCents: 5000, excludedFromBudget: true });

    const moved = await deposits.backfillDeposits();

    expect(moved).toBeGreaterThanOrEqual(1);
    const read = (id: string) => prisma.transaction.findUniqueOrThrow({ where: { id } });
    expect((await read(stuck.id)).categorizedBy).toBe("deposit");
    expect((await read(stuck.id)).reviewed).toBe(true);
    // The household's own choice survives untouched.
    const kept = await read(alreadyCategorized.id);
    expect(kept.categorizedBy).toBe("user");
    expect(kept.budgetLineId).toBe(line.id);
    // A debit is still spending and still needs a decision.
    const debitAfter = await read(debit.id);
    expect(debitAfter.reviewed).toBe(false);
    expect(debitAfter.categorizedBy).toBeNull();
    // Excluded rows are not touched.
    expect((await read(excluded.id)).reviewed).toBe(false);
  });
});

describe("deposit lists", () => {
  it("listDeposits returns deposits newest first, and excludes excluded ones", async () => {
    const f = await makeFixtures();
    const older = await makeTransaction(f, {
      amountCents: 1000,
      categorizedBy: "deposit",
      reviewed: true,
      postedDate: new Date("2026-07-01T00:00:00Z"),
    });
    const newer = await makeTransaction(f, {
      amountCents: 2000,
      categorizedBy: "deposit",
      reviewed: true,
      postedDate: new Date("2026-07-20T00:00:00Z"),
    });
    const hidden = await makeTransaction(f, {
      amountCents: 3000,
      categorizedBy: "deposit",
      reviewed: true,
      excludedFromBudget: true,
    });

    const ids = (await deposits.listDeposits()).map((d) => d.id);

    expect(ids).toContain(older.id);
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));
    expect(ids).not.toContain(hidden.id);
  });

  it("listAutoSorted leaves deposits out but keeps other reviewed transactions, including ones with no provenance", async () => {
    const f = await makeFixtures();
    const deposit = await makeTransaction(f, { amountCents: 1000, categorizedBy: "deposit", reviewed: true });
    const userSorted = await makeTransaction(f, { amountCents: -1000, categorizedBy: "user", reviewed: true });
    const noProvenance = await makeTransaction(f, { amountCents: -2000, categorizedBy: null, reviewed: true });

    const ids = (await reviewQueue.listAutoSorted()).map((t) => t.id);

    expect(ids).not.toContain(deposit.id);
    expect(ids).toContain(userSorted.id);
    // SQL's `<> 'deposit'` is false for NULL, so this guards the explicit null branch.
    expect(ids).toContain(noProvenance.id);
  });
});
