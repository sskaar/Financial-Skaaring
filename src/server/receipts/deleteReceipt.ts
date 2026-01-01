/**
 * Removing a receipt from the system entirely: its line items, the Receipt row,
 * and the stored image. For a receipt that was never real (a test scan), or one
 * the household doesn't want kept.
 *
 * What it does NOT touch:
 *   - the bank Transaction it was linked to, if any. That's a real bank record
 *     and stays. Once the receipt is gone the transaction simply counts toward
 *     its own budget line again, instead of being split by the receipt's line
 *     items (§10.2 precedence), because the receipt no longer exists to take
 *     precedence;
 *   - any CategorizationRule learned while sorting its line items — those were
 *     the household's own decisions about how an item should be sorted.
 *
 * Order: the rows go first, in one database transaction (so a failure can't
 * leave line items orphaned from a deleted receipt), and the image file after.
 * If the file can't be removed the receipt is still gone and the error is
 * logged — a stray file is harmless, a receipt row pointing at a missing file
 * is not.
 */
import { prisma } from "@/server/db";
import { deleteReceiptImage } from "./storage";

export type DeleteReceiptResult =
  | { ok: true; lineItemCount: number }
  | { ok: false; error: string };

export interface DeleteReceiptOptions {
  /**
   * True while the receipt is being read in the background (processingQueue.ts).
   * Deleting it then would race the pipeline, which is still creating its line
   * items, so the delete is refused until it finishes.
   */
  isBusy?: (receiptId: string) => boolean;
}

export async function deleteReceipt(
  receiptId: string,
  options: DeleteReceiptOptions = {},
): Promise<DeleteReceiptResult> {
  if (options.isBusy?.(receiptId)) {
    return { ok: false, error: "This receipt is still being read. Try again when it finishes." };
  }

  const receipt = await prisma.receipt.findUnique({
    where: { id: receiptId },
    select: { id: true, imagePath: true, _count: { select: { lineItems: true } } },
  });
  if (!receipt) return { ok: false, error: "Receipt not found." };

  await prisma.$transaction([
    prisma.receiptLineItem.deleteMany({ where: { receiptId: receipt.id } }),
    prisma.receipt.delete({ where: { id: receipt.id } }),
  ]);

  try {
    await deleteReceiptImage(receipt.imagePath);
  } catch (err) {
    console.error(`[receipts] deleted receipt ${receipt.id} but could not remove its image:`, err);
  }

  return { ok: true, lineItemCount: receipt._count.lineItems };
}
