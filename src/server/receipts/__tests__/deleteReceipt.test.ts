import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { deleteReceipt as DeleteReceiptFn } from "@/server/receipts/deleteReceipt";
import type * as StorageModule from "@/server/receipts/storage";

/**
 * Deleting a receipt removes it completely (rows + image) without touching the
 * bank transaction it was linked to, and the file deletion can never reach
 * outside the receipt storage folder.
 */

let prisma: PrismaClient;
let deleteReceipt: typeof DeleteReceiptFn;
let storage: typeof StorageModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ deleteReceipt } = await import("@/server/receipts/deleteReceipt"));
  storage = await import("@/server/receipts/storage");
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 0;
function token(): string {
  seq += 1;
  return `${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Writes a throwaway image into the real receipt folder under a name nothing else uses. */
async function makeImageFile(): Promise<string> {
  await mkdir(storage.RECEIPT_STORAGE_ROOT, { recursive: true });
  const name = `zz-delete-test-${token()}.jpg`;
  await writeFile(path.join(storage.RECEIPT_STORAGE_ROOT, name), Buffer.from("not really a jpeg"));
  return name;
}

const fileExists = (name: string) => existsSync(path.join(storage.RECEIPT_STORAGE_ROOT, name));

async function makeReceiptWithItems(itemCount: number, transactionId?: string) {
  const imagePath = await makeImageFile();
  const receipt = await prisma.receipt.create({
    data: {
      imagePath,
      merchant: "Delete Test Store",
      totalCents: 13913,
      status: transactionId ? "reconciled" : "unmatched",
      transactionId: transactionId ?? null,
      lineItems: {
        create: Array.from({ length: itemCount }, (_, i) => ({ name: `ITEM ${i}`, lineTotalCents: 100 + i })),
      },
    },
  });
  return { receipt, imagePath };
}

describe("deleteReceipt", () => {
  it("removes the receipt, all its line items, and its image file", async () => {
    const { receipt, imagePath } = await makeReceiptWithItems(24);
    expect(fileExists(imagePath)).toBe(true);

    const result = await deleteReceipt(receipt.id);

    expect(result).toEqual({ ok: true, lineItemCount: 24 });
    expect(await prisma.receipt.count({ where: { id: receipt.id } })).toBe(0);
    expect(await prisma.receiptLineItem.count({ where: { receiptId: receipt.id } })).toBe(0);
    expect(fileExists(imagePath)).toBe(false);
  });

  it("leaves other receipts and their line items alone", async () => {
    const mine = await makeReceiptWithItems(2);
    const other = await makeReceiptWithItems(3);

    await deleteReceipt(mine.receipt.id);

    expect(await prisma.receipt.count({ where: { id: other.receipt.id } })).toBe(1);
    expect(await prisma.receiptLineItem.count({ where: { receiptId: other.receipt.id } })).toBe(3);
    expect(fileExists(other.imagePath)).toBe(true);
    await deleteReceipt(other.receipt.id); // tidy the file this test created
  });

  it("keeps the bank transaction a reconciled receipt was linked to", async () => {
    const account = await prisma.account.create({
      data: { name: `Delete Test Account ${token()}` },
    });
    const batch = await prisma.importBatch.create({
      data: { accountId: account.id, fileName: "d", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
    });
    const transaction = await prisma.transaction.create({
      data: {
        accountId: account.id,
        importBatchId: batch.id,
        postedDate: new Date("2026-08-15T00:00:00Z"),
        rawDescription: "GROCER",
        normalizedDesc: "GROCER",
        amountCents: -13913,
        status: "posted",
        fingerprint: `delete-fp-${token()}`,
      },
    });
    const { receipt } = await makeReceiptWithItems(2, transaction.id);

    await deleteReceipt(receipt.id);

    expect(await prisma.transaction.count({ where: { id: transaction.id } })).toBe(1);
    const after = await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id }, include: { receipt: true } });
    expect(after.receipt).toBeNull();
  });

  it("succeeds even if the image file is already gone", async () => {
    const { receipt, imagePath } = await makeReceiptWithItems(1);
    await storage.deleteReceiptImage(imagePath);

    expect((await deleteReceipt(receipt.id)).ok).toBe(true);
    expect(await prisma.receipt.count({ where: { id: receipt.id } })).toBe(0);
  });

  it("refuses while the receipt is still being read, and leaves the receipt, its lines and its photo untouched", async () => {
    const { receipt, imagePath } = await makeReceiptWithItems(3);

    const result = await deleteReceipt(receipt.id, { isBusy: (id) => id === receipt.id });

    expect(result.ok).toBe(false);
    expect(await prisma.receipt.count({ where: { id: receipt.id } })).toBe(1);
    expect(await prisma.receiptLineItem.count({ where: { receiptId: receipt.id } })).toBe(3);
    expect(fileExists(imagePath)).toBe(true);

    // Once it is no longer busy, the same call goes through.
    expect((await deleteReceipt(receipt.id, { isBusy: () => false })).ok).toBe(true);
    expect(await prisma.receipt.count({ where: { id: receipt.id } })).toBe(0);
  });

  it("reports a missing receipt instead of throwing", async () => {
    expect(await deleteReceipt("does-not-exist")).toEqual({ ok: false, error: "Receipt not found." });
  });
});

describe("deleteReceiptImage containment", () => {
  it("refuses a path that escapes the storage folder, and the folder itself", async () => {
    await expect(storage.deleteReceiptImage("../../package.json")).rejects.toThrow(/outside storage root/);
    await expect(storage.deleteReceiptImage("..")).rejects.toThrow(/outside storage root/);
    await expect(storage.deleteReceiptImage(".")).rejects.toThrow(/outside storage root/);
    expect(existsSync(path.join(process.cwd(), "package.json"))).toBe(true);
  });

  it("refuses an absolute path elsewhere", async () => {
    const elsewhere = path.resolve(process.cwd(), "package.json");
    await expect(storage.deleteReceiptImage(elsewhere)).rejects.toThrow(/outside storage root/);
    expect(existsSync(elsewhere)).toBe(true);
  });
});
