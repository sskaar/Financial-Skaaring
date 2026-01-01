/**
 * Shown on a receipt's own page while it is still being read, or when it has
 * stalled (see server/receipts/processingQueue.ts). Renders nothing once the
 * receipt has finished processing.
 */
import { Loader2 } from "lucide-react";
import { receiptProcessingState } from "@/server/receipts/processingQueue";
import { AutoRefresh } from "./AutoRefresh";
import { retryReceiptAction } from "./actions";

export function ReceiptProcessingNotice({
  receipt,
}: {
  receipt: { id: string; status: string; createdAt: Date };
}) {
  const state = receiptProcessingState(receipt);
  if (state === "done") return null;

  if (state === "processing") {
    return (
      <>
        <AutoRefresh active />
        <div className="flex items-center gap-3 card p-4 text-sm text-ink" role="status">
          <Loader2 size={18} strokeWidth={2.5} className="shrink-0 animate-spin text-accent" />
          <p>
            Processing receipt. This page refreshes automatically.
          </p>
        </div>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-caution-soft p-4 text-sm text-ink" role="alert">
      <p className="font-semibold">This receipt didn&apos;t finish processing.</p>
      <p>
        The photo couldn&apos;t be read, or the app restarted partway through. Retrying picks up
        where it stopped.
      </p>
      <form action={retryReceiptAction}>
        <input type="hidden" name="receiptId" value={receipt.id} />
        <button type="submit" className="btn btn-primary btn-sm">
          Retry
        </button>
      </form>
    </div>
  );
}
