import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { findTransactionHistoryMatch as FindHistoryMatchFn } from "@/server/categorization/historyMatch";
import { CONFIDENCE_HISTORY } from "@/server/categorization/constants";

let prisma: PrismaClient;
let findTransactionHistoryMatch: typeof FindHistoryMatchFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ findTransactionHistoryMatch } = await import("@/server/categorization/historyMatch"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 5000;
async function makeAccount() {
  seq += 1;
  return prisma.account.create({
    data: { name: `History Test Account ${seq}` },
  });
}
async function makeImportBatch(accountId: string) {
  return prisma.importBatch.create({
    data: {
      accountId,
      fileName: "history-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
}
async function makeBudgetLine() {
  seq += 1;
  const budgetMonth = await prisma.budgetMonth.create({
    data: { year: seq, month: 1, status: "draft" },
  });
  const group = await prisma.budgetGroup.create({
    data: { budgetMonthId: budgetMonth.id, name: "Test Group" },
  });
  return prisma.budgetLine.create({ data: { groupId: group.id, name: "Test Line" } });
}

interface TxnOverrides {
  normalizedDesc: string;
  categorizedBy?: string | null;
  budgetLineId?: string | null;
  itemCategoryId?: string | null;
  createdAt?: Date;
}

/**
 * Transaction.normalizedDesc participates in a GLOBAL (not accountId-scoped)
 * query here, by design — §9.1 step 2 reuses "prior categorized items"
 * across the whole household's history. Every test file in this suite
 * shares one physical SQLite database run in parallel (see
 * vitest.global-setup.ts), so every normalizedDesc used for a *categorized*
 * transaction below embeds `randomToken()` to stay collision-proof against
 * this file's other tests and every other test file.
 */
function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

async function makeTransaction(accountId: string, importBatchId: string, overrides: TxnOverrides) {
  seq += 1;
  return prisma.transaction.create({
    data: {
      accountId,
      importBatchId,
      postedDate: new Date("2026-08-01T00:00:00Z"),
      rawDescription: overrides.normalizedDesc,
      normalizedDesc: overrides.normalizedDesc,
      amountCents: -1000,
      status: "posted",
      fingerprint: `history-fp-${seq}`,
      budgetLineId: overrides.budgetLineId ?? null,
      itemCategoryId: overrides.itemCategoryId ?? null,
      categorizedBy: overrides.categorizedBy ?? null,
      confidence: overrides.categorizedBy ? 1.0 : null,
      reviewed: Boolean(overrides.categorizedBy),
      ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
    },
  });
}

describe("findTransactionHistoryMatch (§9.1 step 2 — 'sort it like last time')", () => {
  it("returns null when nothing shares the normalizedDesc", async () => {
    const result = await findTransactionHistoryMatch(`NOTHING LIKE THIS EXISTS ${randomToken()}`);
    expect(result).toBeNull();
  });

  it("returns null when a prior row shares the text but was never categorized", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `UNCATEGORIZED MERCHANT ${randomToken()}`;
    await makeTransaction(account.id, batch.id, { normalizedDesc: merchant });

    const result = await findTransactionHistoryMatch(merchant);
    expect(result).toBeNull();
  });

  it("reuses a prior categorized transaction's itemCategoryId + budgetLineId at CONFIDENCE_HISTORY", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine();
    const itemCategory = await prisma.itemCategory.create({
      data: { name: `History Category ${seq}`, budgetLineId: line.id },
    });
    const merchant = `COFFEE SHOP ${randomToken()}`;
    await makeTransaction(account.id, batch.id, {
      normalizedDesc: merchant,
      categorizedBy: "user",
      budgetLineId: line.id,
      itemCategoryId: itemCategory.id,
    });

    const result = await findTransactionHistoryMatch(merchant);
    expect(result).not.toBeNull();
    expect(result?.itemCategoryId).toBe(itemCategory.id);
    expect(result?.budgetLineId).toBe(line.id);
    expect(result?.confidence).toBe(CONFIDENCE_HISTORY);
  });

  it("supports a budget-line-only history match (no ItemCategory — Rent-style item)", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const rentLine = await makeBudgetLine();
    const merchant = `RENT PAYMENT ${randomToken()}`;
    await makeTransaction(account.id, batch.id, {
      normalizedDesc: merchant,
      categorizedBy: "user",
      budgetLineId: rentLine.id,
      itemCategoryId: null,
    });

    const result = await findTransactionHistoryMatch(merchant);
    expect(result?.itemCategoryId).toBeNull();
    expect(result?.budgetLineId).toBe(rentLine.id);
  });

  it("reuses the MOST RECENT prior categorization when more than one exists", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const olderLine = await makeBudgetLine();
    const newerLine = await makeBudgetLine();
    const merchant = `REPEATED MERCHANT ${randomToken()}`;

    await makeTransaction(account.id, batch.id, {
      normalizedDesc: merchant,
      categorizedBy: "user",
      budgetLineId: olderLine.id,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    await makeTransaction(account.id, batch.id, {
      normalizedDesc: merchant,
      categorizedBy: "user",
      budgetLineId: newerLine.id,
      createdAt: new Date("2026-02-01T00:00:00Z"),
    });

    const result = await findTransactionHistoryMatch(merchant);
    expect(result?.budgetLineId).toBe(newerLine.id);
  });
});
