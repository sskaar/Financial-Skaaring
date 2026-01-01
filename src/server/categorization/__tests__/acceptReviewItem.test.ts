import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { acceptReviewItem as AcceptReviewItemFn } from "@/server/categorization/acceptReviewItem";

/**
 * docs/DESIGN.md §9.3 "Looks right" accept action — specifically the guard
 * added after a real household bug: a Transaction/ReceiptLineItem with no
 * budgetLineId got accepted via "Looks right" (reviewed=true, no category),
 * which silently and permanently excluded it from computeLineSpending.ts's
 * (§10.2) sums (it only ever sums items carrying a budgetLineId) with no way
 * back short of finding it again in the collapsed "auto-sorted" section.
 */

let prisma: PrismaClient;
let acceptReviewItem: typeof AcceptReviewItemFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ acceptReviewItem } = await import("@/server/categorization/acceptReviewItem"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 9000;

function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

async function makeAccount() {
  seq += 1;
  return prisma.account.create({
    data: { name: `Accept Test Account ${seq}` },
  });
}
async function makeImportBatch(accountId: string) {
  return prisma.importBatch.create({
    data: {
      accountId,
      fileName: "accept-fixture",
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

async function makeTransaction(accountId: string, importBatchId: string, budgetLineId: string | null) {
  return prisma.transaction.create({
    data: {
      accountId,
      importBatchId,
      postedDate: new Date("2026-08-01T00:00:00Z"),
      rawDescription: `MERCHANT ${randomToken()}`,
      normalizedDesc: `MERCHANT ${randomToken()}`,
      amountCents: -1500,
      status: "posted",
      fingerprint: `accept-fp-${randomToken()}`,
      budgetLineId,
      confidence: budgetLineId ? 0.6 : 0.5,
      categorizedBy: "ai",
      reviewed: false,
    },
  });
}

async function makeReceiptWithLineItem(budgetLineId: string | null) {
  const receipt = await prisma.receipt.create({
    data: { imagePath: "/tmp/accept-fixture.jpg", status: "extracted" },
  });
  return prisma.receiptLineItem.create({
    data: {
      receiptId: receipt.id,
      name: `Item ${randomToken()}`,
      lineTotalCents: 499,
      budgetLineId,
      confidence: budgetLineId ? 0.6 : 0.5,
      categorizedBy: "ai",
      reviewed: false,
    },
  });
}

describe("acceptReviewItem (§9.3 accept guard)", () => {
  it("marks a categorized transaction reviewed=true", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine();
    const transaction = await makeTransaction(account.id, batch.id, line.id);

    const accepted = await acceptReviewItem({ kind: "transaction", id: transaction.id });

    expect(accepted).toBe(true);
    const updated = await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } });
    expect(updated.reviewed).toBe(true);
  });

  it("refuses to accept a transaction with no budgetLineId, leaving reviewed=false", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const transaction = await makeTransaction(account.id, batch.id, null);

    const accepted = await acceptReviewItem({ kind: "transaction", id: transaction.id });

    expect(accepted).toBe(false);
    const updated = await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } });
    expect(updated.reviewed).toBe(false);
  });

  it("marks a categorized ReceiptLineItem reviewed=true", async () => {
    const line = await makeBudgetLine();
    const lineItem = await makeReceiptWithLineItem(line.id);

    const accepted = await acceptReviewItem({ kind: "line_item", id: lineItem.id });

    expect(accepted).toBe(true);
    const updated = await prisma.receiptLineItem.findUniqueOrThrow({ where: { id: lineItem.id } });
    expect(updated.reviewed).toBe(true);
  });

  it("refuses to accept a ReceiptLineItem with no budgetLineId, leaving reviewed=false", async () => {
    const lineItem = await makeReceiptWithLineItem(null);

    const accepted = await acceptReviewItem({ kind: "line_item", id: lineItem.id });

    expect(accepted).toBe(false);
    const updated = await prisma.receiptLineItem.findUniqueOrThrow({ where: { id: lineItem.id } });
    expect(updated.reviewed).toBe(false);
  });
});
