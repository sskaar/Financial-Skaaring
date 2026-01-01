/**
 * Receipt intake — docs/DESIGN.md §8.1 step 1: "user captures/uploads an
 * image (phone camera). Store the file locally; create a Receipt with
 * status 'unprocessed'."
 *
 * Deliberately does nothing else — no extraction, no categorization, no
 * reconciliation. processReceipt.ts orchestrates those as separate steps
 * (see its header for why), called by the upload Server Action right after
 * this function returns.
 */
import { prisma } from "@/server/db";
import { isSupportedReceiptMime, saveReceiptImage } from "./storage";

export interface IntakeReceiptInput {
  image: Buffer;
  mime: string;
}

export async function intakeReceipt({ image, mime }: IntakeReceiptInput) {
  if (image.length === 0) {
    throw new Error("Receipt image is empty");
  }
  if (!isSupportedReceiptMime(mime)) {
    throw new Error(`Unsupported image type: ${JSON.stringify(mime)} (expected JPEG, PNG, WebP, or GIF)`);
  }

  const imagePath = await saveReceiptImage(image, mime);

  return prisma.receipt.create({
    data: {
      imagePath,
      status: "unprocessed",
    },
  });
}
