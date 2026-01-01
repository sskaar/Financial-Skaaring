import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { applyUserCorrection as ApplyUserCorrectionFn } from "@/server/categorization/applyUserCorrection";

/**
 * docs/DESIGN.md §9.2 "Learning from corrections", implemented step-for-step.
 * Step 3 (optional bulk re-categorize) is explicitly out of scope.
 */

let prisma: PrismaClient;
let applyUserCorrection: typeof ApplyUserCorrectionFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ applyUserCorrection } = await import("@/server/categorization/applyUserCorrection"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 7000;

async function makeAccount() {
  seq += 1;
  return prisma.account.create({
    data: { name: `Correction Test Account ${seq}` },
  });
}
async function makeImportBatch(accountId: string) {
  return prisma.importBatch.create({
    data: {
      accountId,
      fileName: "correction-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
}
async function makeBudgetLine(name = "Test Line") {
  seq += 1;
  const budgetMonth = await prisma.budgetMonth.create({
    data: { year: seq, month: 1, status: "draft" },
  });
  const group = await prisma.budgetGroup.create({
    data: { budgetMonthId: budgetMonth.id, name: "Test Group" },
  });
  return prisma.budgetLine.create({ data: { groupId: group.id, name } });
}
async function makeItemCategory(budgetLineId: string) {
  seq += 1;
  return prisma.itemCategory.create({
    data: { name: `Correction Category ${seq}`, budgetLineId },
  });
}
async function makeUncategorizedTransaction(
  accountId: string,
  importBatchId: string,
  normalizedDesc: string,
) {
  seq += 1;
  return prisma.transaction.create({
    data: {
      accountId,
      importBatchId,
      postedDate: new Date("2026-08-01T00:00:00Z"),
      rawDescription: normalizedDesc,
      normalizedDesc,
      amountCents: -1500,
      status: "posted",
      fingerprint: `correction-fp-${seq}`,
      budgetLineId: null,
      itemCategoryId: null,
      confidence: null,
      categorizedBy: null,
      reviewed: false,
    },
  });
}
/**
 * CategorizationRule.pattern is a GLOBAL table with no per-test isolation
 * boundary, and every test file here shares one physical SQLite database
 * run in parallel (see vitest.global-setup.ts) — every merchant/item-name
 * string that becomes a rule pattern below embeds this token.
 */
function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

async function makeReceiptWithLineItem(name: string) {
  const receipt = await prisma.receipt.create({
    data: { imagePath: "/tmp/fixture.jpg", status: "extracted" },
  });
  const lineItem = await prisma.receiptLineItem.create({
    data: { receiptId: receipt.id, name, lineTotalCents: 599 },
  });
  return lineItem;
}

describe("applyUserCorrection (§9.2)", () => {
  it("sets confidence=1.0, categorizedBy='user', reviewed=true, and the chosen item_category (+ its budgetLine)", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine();
    const itemCategory = await makeItemCategory(line.id);
    const transaction = await makeUncategorizedTransaction(
      account.id,
      batch.id,
      `SOME MERCHANT ${randomToken()}`,
    );

    await applyUserCorrection({
      target: { kind: "transaction", id: transaction.id, normalizedText: transaction.normalizedDesc },
      category: { type: "item_category", itemCategoryId: itemCategory.id },
    });

    const updated = await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } });
    expect(updated.itemCategoryId).toBe(itemCategory.id);
    expect(updated.budgetLineId).toBe(line.id);
    expect(updated.confidence).toBe(1.0);
    expect(updated.categorizedBy).toBe("user");
    expect(updated.reviewed).toBe(true);
  });

  it("sets itemCategoryId=null when the user picks a BudgetLine directly (Rent-style item)", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const rentLine = await makeBudgetLine("Rent");
    const transaction = await makeUncategorizedTransaction(
      account.id,
      batch.id,
      `LANDLORD LLC ${randomToken()}`,
    );

    await applyUserCorrection({
      target: { kind: "transaction", id: transaction.id, normalizedText: transaction.normalizedDesc },
      category: { type: "budget_line", budgetLineId: rentLine.id },
    });

    const updated = await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } });
    expect(updated.itemCategoryId).toBeNull();
    expect(updated.budgetLineId).toBe(rentLine.id);
  });

  it("creates a merchant_exact CategorizationRule keyed on normalizedDesc for a transaction correction", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine();
    const itemCategory = await makeItemCategory(line.id);
    const merchant = `NEWRULE MERCHANT ${randomToken()}`;
    const transaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);

    await applyUserCorrection({
      target: { kind: "transaction", id: transaction.id, normalizedText: transaction.normalizedDesc },
      category: { type: "item_category", itemCategoryId: itemCategory.id },
    });

    const rule = await prisma.categorizationRule.findFirst({
      where: { matchType: "merchant_exact", pattern: merchant },
    });
    expect(rule).not.toBeNull();
    expect(rule?.itemCategoryId).toBe(itemCategory.id);
    expect(rule?.budgetLineId).toBe(line.id);
    expect(rule?.hitCount).toBe(1);
    expect(rule?.lastUsedAt).not.toBeNull();
  });

  it("createRule: false still categorizes the transaction but saves no CategorizationRule (e.g. Target)", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine();
    const itemCategory = await makeItemCategory(line.id);
    const merchant = `ONEOFF MERCHANT ${randomToken()}`;
    const transaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);

    await applyUserCorrection({
      target: { kind: "transaction", id: transaction.id, normalizedText: transaction.normalizedDesc },
      category: { type: "item_category", itemCategoryId: itemCategory.id },
      createRule: false,
    });

    const updated = await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } });
    expect(updated.budgetLineId).toBe(line.id);
    expect(updated.categorizedBy).toBe("user");
    expect(updated.reviewed).toBe(true);
    expect(await prisma.categorizationRule.count({ where: { pattern: merchant } })).toBe(0);
  });

  it("bumps hitCount/lastUsedAt on an existing rule instead of creating a duplicate", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine();
    const itemCategory = await makeItemCategory(line.id);

    const merchant = `REPEATED CORRECTION MERCHANT ${randomToken()}`;
    const firstTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);
    await applyUserCorrection({
      target: {
        kind: "transaction",
        id: firstTransaction.id,
        normalizedText: firstTransaction.normalizedDesc,
      },
      category: { type: "item_category", itemCategoryId: itemCategory.id },
    });

    const secondTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);
    await applyUserCorrection({
      target: {
        kind: "transaction",
        id: secondTransaction.id,
        normalizedText: secondTransaction.normalizedDesc,
      },
      category: { type: "item_category", itemCategoryId: itemCategory.id },
    });

    const rules = await prisma.categorizationRule.findMany({
      where: { matchType: "merchant_exact", pattern: merchant },
    });
    expect(rules).toHaveLength(1);
    expect(rules[0].hitCount).toBe(2);
  });

  it("uses a 'keyword' rule (not merchant_exact) for a ReceiptLineItem correction, and updates the line item itself", async () => {
    const line = await makeBudgetLine("Groceries-ish");
    const itemCategory = await makeItemCategory(line.id);
    const itemName = `ORGANIC BANANAS ${randomToken()}`;
    const lineItem = await makeReceiptWithLineItem(itemName);

    await applyUserCorrection({
      target: { kind: "line_item", id: lineItem.id, normalizedText: itemName },
      category: { type: "item_category", itemCategoryId: itemCategory.id },
    });

    const updatedLineItem = await prisma.receiptLineItem.findUniqueOrThrow({
      where: { id: lineItem.id },
    });
    expect(updatedLineItem.itemCategoryId).toBe(itemCategory.id);
    expect(updatedLineItem.budgetLineId).toBe(line.id);
    expect(updatedLineItem.categorizedBy).toBe("user");
    expect(updatedLineItem.reviewed).toBe(true);

    const rule = await prisma.categorizationRule.findFirst({
      where: { matchType: "keyword", pattern: itemName },
    });
    expect(rule).not.toBeNull();
    expect(rule?.itemCategoryId).toBe(itemCategory.id);
  });
});
