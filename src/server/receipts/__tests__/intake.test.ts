import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { intakeReceipt as IntakeReceiptFn } from "@/server/receipts/intake";
import { RECEIPT_STORAGE_ROOT } from "@/server/receipts/storage";

/**
 * docs/DESIGN.md §8.1 step 1: intake creates a Receipt with status
 * "unprocessed" and stores the image locally (never in `public/`).
 */

let prisma: PrismaClient;
let intakeReceipt: typeof IntakeReceiptFn;
const createdImagePaths: string[] = [];

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ intakeReceipt } = await import("@/server/receipts/intake"));
});

afterAll(async () => {
  await prisma.$disconnect();
  await Promise.all(
    createdImagePaths.map((imagePath) =>
      rm(path.join(RECEIPT_STORAGE_ROOT, imagePath), { force: true }).catch(() => {}),
    ),
  );
});

const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

describe("intakeReceipt", () => {
  it("creates a Receipt with status unprocessed and a stored imagePath", async () => {
    const receipt = await intakeReceipt({ image: MINIMAL_PNG, mime: "image/png" });
    createdImagePaths.push(receipt.imagePath);

    expect(receipt.status).toBe("unprocessed");
    expect(receipt.imagePath.length).toBeGreaterThan(0);
    expect(receipt.merchant).toBeNull();
    expect(receipt.transactionId).toBeNull();
  });

  it("rejects an unsupported image type rather than silently accepting it", async () => {
    await expect(
      intakeReceipt({ image: MINIMAL_PNG, mime: "application/pdf" }),
    ).rejects.toThrow();
  });

  it("rejects an empty image buffer", async () => {
    await expect(intakeReceipt({ image: Buffer.alloc(0), mime: "image/png" })).rejects.toThrow();
  });
});
