"use server";

/**
 * Thin Server Action wrappers around src/server/receipts/ (CLAUDE.md's "each
 * module = pure, unit-tested functions + a thin route/action wrapper"
 * convention).
 *
 * Upload only SAVES the photo and QUEUES the receipt; the §8.1 pipeline
 * (extraction -> categorization -> reconciliation) then runs in the background
 * (processingQueue.ts). It used to run inside the upload request, so the form
 * sat on "Processing..." for a minute or more and a second receipt couldn't be
 * scanned until the first finished. Returning as soon as the photo is saved
 * means the household can scan the next one straight away.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { deleteReceipt } from "@/server/receipts/deleteReceipt";
import { intakeReceipt } from "@/server/receipts/intake";
import { getReceiptProcessor } from "@/server/receipts/processingQueue";

export interface UploadReceiptActionState {
  error?: string;
  /** Set when a receipt was just queued; the form uses a change in it to reset itself for the next scan. */
  queuedId?: string;
}

export async function uploadReceiptAction(
  _prevState: UploadReceiptActionState,
  formData: FormData,
): Promise<UploadReceiptActionState> {
  const file = formData.get("image");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose a receipt photo to upload." };
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const receipt = await intakeReceipt({ image: Buffer.from(arrayBuffer), mime: file.type });
    getReceiptProcessor().start(receipt.id);
    revalidatePath("/receipts");
    return { queuedId: receipt.id };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Upload failed" };
  }
}

/**
 * Retry a receipt that stalled — its first read failed, or the server restarted
 * mid-run. Resumes from wherever it stopped (see resumeReceiptProcessing), and is
 * a no-op if the receipt is already queued or running.
 */
export async function retryReceiptAction(formData: FormData): Promise<void> {
  const receiptId = formData.get("receiptId");
  if (typeof receiptId !== "string" || receiptId.length === 0) return;

  getReceiptProcessor().start(receiptId);
  revalidatePath("/receipts");
  revalidatePath(`/receipts/${receiptId}`);
}

export interface DeleteReceiptActionState {
  error?: string;
}

/**
 * Delete a receipt for good: its photo, line items and the receipt itself (see
 * deleteReceipt.ts for what it does and doesn't touch). The button asks for
 * confirmation first; this refuses while the receipt is still being read.
 */
export async function deleteReceiptAction(
  _prevState: DeleteReceiptActionState,
  formData: FormData,
): Promise<DeleteReceiptActionState> {
  const receiptId = formData.get("receiptId");
  if (typeof receiptId !== "string" || receiptId.length === 0) {
    return { error: "Missing receipt." };
  }

  let result;
  try {
    result = await deleteReceipt(receiptId, { isBusy: (id) => getReceiptProcessor().isActive(id) });
  } catch (err) {
    console.error(`[receipts] delete failed for ${receiptId}:`, err);
    return { error: "Could not delete that receipt." };
  }
  if (!result.ok) return { error: result.error };

  revalidatePath("/receipts");
  revalidatePath("/review");
  revalidatePath("/");
  // `redirect()` throws internally, so it stays outside the try/catch above.
  redirect("/receipts");
}
