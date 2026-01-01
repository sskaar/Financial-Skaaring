/**
 * Receipt processing runs in the BACKGROUND (docs/DESIGN.md §8.1). Reading a
 * receipt photo and sorting a couple dozen line items takes a minute or more;
 * when the upload request waited for all of it, the household couldn't scan a
 * second receipt until the first finished. Now the upload only saves the photo
 * and queues the receipt, and this queue works through the pipeline while the
 * household carries on.
 *
 * Properties:
 *   - Concurrency is capped (MAX_CONCURRENT_RECEIPTS). A stack of receipts
 *     scanned at once shouldn't fire dozens of simultaneous AI calls and trip
 *     rate limits; the rest wait their turn.
 *   - A receipt is never queued twice: starting one that is already queued or
 *     running is a no-op, so a double-tap on Retry can't process it in parallel
 *     with itself (which would create its line items twice).
 *   - A failure is logged and never escapes. The run is detached from any
 *     request, so an unhandled rejection would otherwise take the process down.
 *   - The queue lives in memory. A server restart drops it, leaving receipts
 *     mid-pipeline; `receiptProcessingState` calls those "stalled" (not stuck
 *     "processing" forever) and the Retry button resumes them.
 *
 * `createReceiptProcessor` is a factory so tests can inject a fake `run` and a
 * small cap; the app uses one shared instance (`getReceiptProcessor`).
 */
import { resumeReceiptProcessing } from "./processReceipt";

/** At most this many receipts are processed at the same moment. */
export const MAX_CONCURRENT_RECEIPTS = 3;

/**
 * How long a receipt that is `unprocessed`/`extracted` is assumed to still be
 * running when nothing in this process is tracking it (it was started by an
 * earlier process, or by another worker). Past this it is "stalled".
 */
export const PROCESSING_WINDOW_MS = 5 * 60 * 1000;

export interface ReceiptProcessor {
  /** Queue a receipt. No-op if it is already queued or running. */
  start(receiptId: string): void;
  /** True while the receipt is queued or running in this process. */
  isActive(receiptId: string): boolean;
}

export function createReceiptProcessor(options: {
  run: (receiptId: string) => Promise<unknown>;
  maxConcurrent: number;
}): ReceiptProcessor {
  const { run, maxConcurrent } = options;
  const queue: string[] = [];
  const pending = new Set<string>(); // queued + running
  let running = 0;

  function pump(): void {
    while (running < maxConcurrent && queue.length > 0) {
      const receiptId = queue.shift() as string;
      running += 1;
      // `Promise.resolve().then` so even a synchronous throw from `run` is caught.
      Promise.resolve()
        .then(() => run(receiptId))
        .catch((err) => {
          console.error(`[receipts:queue] processing receipt ${receiptId} failed:`, err);
        })
        .finally(() => {
          running -= 1;
          pending.delete(receiptId);
          pump();
        });
    }
  }

  return {
    start(receiptId) {
      if (pending.has(receiptId)) return;
      pending.add(receiptId);
      queue.push(receiptId);
      pump();
    },
    isActive(receiptId) {
      return pending.has(receiptId);
    },
  };
}

// Held on globalThis, like the Prisma client: Next.js can load a module more
// than once (separate route bundles, dev hot reload), and a second copy of this
// queue wouldn't know what the first is already processing.
const globalForProcessor = globalThis as unknown as { __receiptProcessor?: ReceiptProcessor };

/** The app's one shared receipt processor. */
export function getReceiptProcessor(): ReceiptProcessor {
  if (!globalForProcessor.__receiptProcessor) {
    globalForProcessor.__receiptProcessor = createReceiptProcessor({
      run: (receiptId) => resumeReceiptProcessing(receiptId),
      maxConcurrent: MAX_CONCURRENT_RECEIPTS,
    });
  }
  return globalForProcessor.__receiptProcessor;
}

export type ReceiptProcessingState = "processing" | "stalled" | "done";

/**
 * Where a receipt is in its pipeline, for the UI:
 *   processing — queued/running here, or too recently created to call stalled
 *   stalled    — still unprocessed/extracted but nothing is working on it
 *                (a failed read, or a restart mid-run): offer Retry
 *   done       — reconciled or unmatched; the pipeline finished
 */
export function receiptProcessingState(
  receipt: { id: string; status: string; createdAt: Date },
  processor: ReceiptProcessor = getReceiptProcessor(),
  now: Date = new Date(),
): ReceiptProcessingState {
  if (receipt.status !== "unprocessed" && receipt.status !== "extracted") return "done";
  if (processor.isActive(receipt.id)) return "processing";
  return now.getTime() - receipt.createdAt.getTime() < PROCESSING_WINDOW_MS ? "processing" : "stalled";
}
