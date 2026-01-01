import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AiAdapter } from "@/server/ai/adapter";
import type { resumeReceiptProcessing as ResumeFn } from "@/server/receipts/processReceipt";

/**
 * Retry and the background queue run resumeReceiptProcessing, because a receipt
 * can be left mid-pipeline (a failed first read, a server restart). Resuming
 * must finish the job WITHOUT redoing finished work: re-extracting would create
 * every line item a second time.
 */

let prisma: PrismaClient;
let resumeReceiptProcessing: typeof ResumeFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ resumeReceiptProcessing } = await import("@/server/receipts/processReceipt"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 0;
function token(): string {
  seq += 1;
  return `${seq}-${Math.random().toString(36).slice(2, 7)}`;
}

/** A fake AI that records what it was asked, and never touches the network. */
function fakeAdapter() {
  const categorized: string[] = [];
  let extractCalls = 0;
  const adapter: AiAdapter = {
    categorizeItem: async ({ itemText }) => {
      categorized.push(itemText);
      return { itemCategoryId: null, budgetLineId: null, confidence: 0.5 };
    },
    extractReceipt: async () => {
      extractCalls += 1;
      return { merchant: null, purchaseDate: null, lineItems: [], subtotal: null, tax: null, tip: null, total: null };
    },
  };
  return { adapter, categorized, extractCalls: () => extractCalls };
}

describe("resumeReceiptProcessing", () => {
  it("an 'extracted' receipt cut short is finished by categorizing ONLY its uncategorized lines, then reconciling", async () => {
    const receipt = await prisma.receipt.create({
      data: {
        imagePath: `resume-${token()}.jpg`,
        status: "extracted",
        merchant: "Resume Store",
        totalCents: 1000,
        lineItems: {
          create: [
            { name: "ALREADY DONE", lineTotalCents: 300, categorizedBy: "ai", confidence: 0.7 },
            { name: "NEEDS SORTING ONE", lineTotalCents: 300 },
            { name: "NEEDS SORTING TWO", lineTotalCents: 400 },
          ],
        },
      },
    });
    const fake = fakeAdapter();

    const result = await resumeReceiptProcessing(receipt.id, fake.adapter);

    // The finished line is not sorted (and billed) a second time.
    expect(fake.categorized.sort()).toEqual(["NEEDS SORTING ONE", "NEEDS SORTING TWO"]);
    expect(fake.extractCalls()).toBe(0);
    expect(result.extracted).toBe(true);
    // Reconciliation ran: with no purchase date it can't match, so it ends unmatched.
    expect(result.reconciliation?.status).toBe("unmatched");
    expect((await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } })).status).toBe("unmatched");
  });

  it("never creates line items a second time for an extracted receipt", async () => {
    const receipt = await prisma.receipt.create({
      data: {
        imagePath: `resume-${token()}.jpg`,
        status: "extracted",
        merchant: "Resume Store",
        totalCents: 500,
        lineItems: { create: [{ name: "ONLY ITEM", lineTotalCents: 500 }] },
      },
    });

    await resumeReceiptProcessing(receipt.id, fakeAdapter().adapter);

    expect(await prisma.receiptLineItem.count({ where: { receiptId: receipt.id } })).toBe(1);
  });

  it("an 'unprocessed' receipt gets the whole pipeline, starting with a read of its photo", async () => {
    const fake = fakeAdapter();
    // The fake read returns nothing usable, which leaves the receipt unprocessed
    // (the "failed first read" case) — but it proves the full pipeline was entered.
    const receipt = await prisma.receipt.create({ data: { imagePath: "does-not-need-to-exist.jpg", status: "unprocessed" } });

    // The image file isn't there, so the read step itself throws; resume lets that
    // surface (the queue logs it) rather than pretending the receipt was processed.
    await expect(resumeReceiptProcessing(receipt.id, fake.adapter)).rejects.toThrow();
    expect((await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } })).status).toBe("unprocessed");
  });

  it("does nothing to a receipt that already finished", async () => {
    const receipt = await prisma.receipt.create({
      data: {
        imagePath: `resume-${token()}.jpg`,
        status: "unmatched",
        lineItems: { create: [{ name: "DONE ITEM", lineTotalCents: 100 }] },
      },
    });
    const fake = fakeAdapter();

    const result = await resumeReceiptProcessing(receipt.id, fake.adapter);

    expect(fake.categorized).toEqual([]);
    expect(fake.extractCalls()).toBe(0);
    expect(result).toEqual({ extracted: true, reconciliation: null });
  });

  it("returns quietly for a receipt that no longer exists", async () => {
    expect(await resumeReceiptProcessing("does-not-exist", fakeAdapter().adapter)).toEqual({
      extracted: false,
      reconciliation: null,
    });
  });
});
