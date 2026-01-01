import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AiAdapter, ReceiptExtraction } from "@/server/ai/adapter";
import type { intakeReceipt as IntakeReceiptFn } from "@/server/receipts/intake";
import type { processReceipt as ProcessReceiptFn } from "@/server/receipts/processReceipt";
import { RECEIPT_STORAGE_ROOT } from "@/server/receipts/storage";

/**
 * docs/DESIGN.md §8.1 steps 2-4, end to end, via processReceipt(). Uses a
 * FAKE AiAdapter exclusively (both `extractReceipt` and `categorizeItem`) —
 * this test suite never calls the real Anthropic API, per CLAUDE.md's
 * non-negotiable testing rule (same as Phase 3).
 *
 * Line-item categorization is verified through the REAL categorize()
 * function (called internally by processReceipt.ts) — not a second fake —
 * by asserting the persisted ReceiptLineItem rows after the pipeline runs.
 */

let prisma: PrismaClient;
let intakeReceipt: typeof IntakeReceiptFn;
let processReceipt: typeof ProcessReceiptFn;

// Real files this suite writes under storage/receipts/ via intakeReceipt
// (intentional per the phase task's storage design — no DB-only fake) —
// tracked and deleted in afterAll so repeated test runs don't accumulate
// disposable tiny PNGs, mirroring vitest.global-setup.ts's disposable-SQLite
// -file philosophy.
const createdImagePaths: string[] = [];

async function makeTestReceipt() {
  const receipt = await intakeReceipt({ image: MINIMAL_PNG, mime: "image/png" });
  createdImagePaths.push(receipt.imagePath);
  return receipt;
}

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ intakeReceipt } = await import("@/server/receipts/intake"));
  ({ processReceipt } = await import("@/server/receipts/processReceipt"));
});

afterAll(async () => {
  await prisma.$disconnect();
  await Promise.all(
    createdImagePaths.map((imagePath) =>
      rm(path.join(RECEIPT_STORAGE_ROOT, imagePath), { force: true }).catch(() => {}),
    ),
  );
});

// A minimal, real, valid 1x1 transparent PNG (per the phase task's explicit
// rule 5: "a tiny valid image buffer... is fine... since the FAKE adapter
// never actually decodes it"). intake.ts's storage layer writes real bytes
// to disk, so this needs to be genuine image bytes, not an arbitrary Buffer.
const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

let seq = 12000;
function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

async function makeBudgetLine(name: string) {
  seq += 1;
  const budgetMonth = await prisma.budgetMonth.create({ data: { year: seq, month: 1, status: "draft" } });
  const group = await prisma.budgetGroup.create({
    data: { budgetMonthId: budgetMonth.id, name: "Process Receipt Test Group" },
  });
  return prisma.budgetLine.create({ data: { groupId: group.id, name } });
}

async function makeItemCategory(budgetLineId: string) {
  seq += 1;
  return prisma.itemCategory.create({
    data: { name: `Process Receipt Test Category ${seq}`, budgetLineId },
  });
}

async function makeAccount() {
  seq += 1;
  return prisma.account.create({
    data: { name: `Process Receipt Test Account ${seq}` },
  });
}

async function makeImportBatch(accountId: string) {
  return prisma.importBatch.create({
    data: {
      accountId,
      fileName: "process-receipt-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
}

function buildExtraction(overrides: Partial<ReceiptExtraction>): ReceiptExtraction {
  return {
    merchant: null,
    purchaseDate: null,
    lineItems: [],
    subtotal: null,
    tax: null,
    tip: null,
    total: null,
    ...overrides,
  };
}

describe("processReceipt — full pipeline (§8.1 steps 2-4)", () => {
  it("a fake extraction with 5 line items produces one Receipt + 5 categorized ReceiptLineItems", async () => {
    const groceriesLine = await makeBudgetLine("Groceries");
    const produceCategory = await makeItemCategory(groceriesLine.id);
    const merchant = `GROCER${randomToken()}`;

    const fakeAdapter: AiAdapter = {
      extractReceipt: async () =>
        buildExtraction({
          merchant,
          purchaseDate: "2026-08-01",
          lineItems: [
            { name: "Bananas", quantity: 2, unitPrice: "0.59", lineTotal: "1.18" },
            { name: "Milk", quantity: 1, unitPrice: "3.49", lineTotal: "3.49" },
            { name: "Bread", quantity: 1, unitPrice: "2.99", lineTotal: "2.99" },
            { name: "Shampoo", quantity: 1, unitPrice: "5.99", lineTotal: "5.99" },
            { name: "Eggs", quantity: 1, unitPrice: "4.29", lineTotal: "4.29" },
          ],
          subtotal: "17.94",
          tax: "1.08",
          tip: null,
          total: "19.02",
        }),
      categorizeItem: async () => ({
        itemCategoryId: produceCategory.id,
        budgetLineId: groceriesLine.id,
        confidence: 0.7,
      }),
    };

    const receipt = await makeTestReceipt();
    const result = await processReceipt(receipt.id, fakeAdapter);

    expect(result.extracted).toBe(true);

    const persistedReceipt = await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(persistedReceipt.status).not.toBe("unprocessed");
    expect(persistedReceipt.merchant).toBe(merchant);
    expect(persistedReceipt.subtotalCents).toBe(1794);
    expect(persistedReceipt.taxCents).toBe(108);
    expect(persistedReceipt.tipCents).toBeNull();
    expect(persistedReceipt.totalCents).toBe(1902);
    expect(persistedReceipt.purchaseDate?.toISOString().slice(0, 10)).toBe("2026-08-01");

    const lineItems = await prisma.receiptLineItem.findMany({ where: { receiptId: receipt.id } });
    expect(lineItems).toHaveLength(5);
    for (const item of lineItems) {
      expect(item.itemCategoryId).toBe(produceCategory.id);
      expect(item.budgetLineId).toBe(groceriesLine.id);
      expect(item.confidence).toBe(0.7);
      expect(item.categorizedBy).toBe("ai");
      expect(item.reviewed).toBe(false); // 0.7 < REVIEW_THRESHOLD (0.85)
    }

    const bananas = lineItems.find((i) => i.name === "Bananas");
    expect(bananas?.lineTotalCents).toBe(118);
    expect(bananas?.unitPriceCents).toBe(59);
    expect(bananas?.quantity).toBe(2);
  });

  it("a purchase date printed with a 2-digit year (e.g. \"03/06/26\") resolves to the 2000s, not a guessed/wrong century", async () => {
    // Regression test for a real bug found via live testing against an
    // actual photographed Grocer receipt: the model correctly read "03/06/26"
    // off the receipt, but when asked to convert it to an ISO date itself, it
    // guessed the wrong century (returned 2023 instead of 2026). Fixed by no
    // longer asking the model to convert the date at all — it now reports the
    // date verbatim as printed, and extraction.ts's parsePurchaseDate resolves
    // the 2-digit year deterministically (always 20YY, never AI-guessed).
    const fakeAdapter: AiAdapter = {
      extractReceipt: async () =>
        buildExtraction({
          merchant: "Grocer",
          purchaseDate: "03/06/26",
          lineItems: [{ name: "Bananas", quantity: 1, unitPrice: "0.59", lineTotal: "0.59" }],
          total: "0.59",
        }),
      categorizeItem: async () => ({ itemCategoryId: null, budgetLineId: null, confidence: 0 }),
    };

    const receipt = await makeTestReceipt();
    await processReceipt(receipt.id, fakeAdapter);

    const persisted = await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(persisted.purchaseDate?.toISOString().slice(0, 10)).toBe("2026-03-06");
  });

  it("an AI extraction failure/refusal is handled gracefully — Receipt stays unprocessed, no thrown error", async () => {
    const fakeAdapter: AiAdapter = {
      // The sentinel "nothing usable came back" shape — exactly what
      // realAiAdapter.extractReceipt returns on a refusal/parse failure/API
      // error (src/server/ai/adapter.ts's EMPTY_RECEIPT_EXTRACTION).
      extractReceipt: async () => buildExtraction({}),
      categorizeItem: async () => {
        throw new Error("categorizeItem must never be called when extraction fails");
      },
    };

    const receipt = await makeTestReceipt();

    // The whole point of this test: this must resolve, not throw/crash the
    // upload request.
    const result = await processReceipt(receipt.id, fakeAdapter);

    expect(result.extracted).toBe(false);
    expect(result.reconciliation).toBeNull();

    const persisted = await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(persisted.status).toBe("unprocessed");

    const lineItems = await prisma.receiptLineItem.findMany({ where: { receiptId: receipt.id } });
    expect(lineItems).toHaveLength(0);
  });

  it("reconciles automatically end-to-end when a matching transaction exists", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `TARGETSTORE${randomToken()}`;
    const purchaseDate = new Date("2026-08-03T00:00:00Z");

    seq += 1;
    const transaction = await prisma.transaction.create({
      data: {
        accountId: account.id,
        importBatchId: batch.id,
        postedDate: purchaseDate,
        rawDescription: merchant,
        normalizedDesc: merchant,
        merchant,
        amountCents: -1050,
        status: "posted",
        fingerprint: `process-receipt-fp-${seq}`,
      },
    });

    const fakeAdapter: AiAdapter = {
      extractReceipt: async () =>
        buildExtraction({
          merchant,
          purchaseDate: "2026-08-03",
          lineItems: [{ name: "Widget", quantity: 1, unitPrice: "10.50", lineTotal: "10.50" }],
          total: "10.50",
        }),
      categorizeItem: async () => ({ itemCategoryId: null, budgetLineId: null, confidence: 0 }),
    };

    const receipt = await makeTestReceipt();
    const result = await processReceipt(receipt.id, fakeAdapter);

    expect(result.reconciliation).toEqual({ status: "reconciled", transactionId: transaction.id });

    const persisted = await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(persisted.status).toBe("reconciled");
    expect(persisted.transactionId).toBe(transaction.id);
  });
});
