/**
 * Orchestrates docs/DESIGN.md §8.1's remaining steps (2-4) for one Receipt,
 * matching the "automated first, reviewable always" principle (§1.2)
 * already used for bank sync (categorizeNewTransactions.ts) and
 * transaction categorization: the whole pipeline runs automatically right
 * after upload, with no separate manual trigger per step.
 *
 *   intake (already done by the upload Server Action, src/app/receipts/actions.ts)
 *     -> extraction (extraction.ts, §8.1 step 2)
 *     -> line-item categorization (the EXISTING categorize() from
 *        src/server/categorization/categorize.ts, §8.1 step 3 — NOT
 *        reimplemented here)
 *     -> reconciliation (reconciliation.ts, §8.1 step 4)
 *
 * If extraction fails/refuses, this stops immediately (the Receipt stays
 * "unprocessed" per extraction.ts) — there's nothing to categorize or
 * reconcile yet, and no error is thrown that would crash the upload request.
 * The household sees that as "stalled" and can Retry (see processingQueue.ts).
 */
import type { AiAdapter } from "@/server/ai/adapter";
import { categorize } from "@/server/categorization/categorize";
import { prisma } from "@/server/db";
import { extractReceiptData } from "./extraction";
import { normalizeLineItemName } from "./normalizeLineItem";
import { reconcileReceipt, type ReconciliationResult } from "./reconciliation";

export interface ProcessReceiptResult {
  extracted: boolean;
  reconciliation: ReconciliationResult | null;
}

export async function processReceipt(
  receiptId: string,
  aiAdapter?: AiAdapter,
): Promise<ProcessReceiptResult> {
  const extraction = await extractReceiptData(receiptId, aiAdapter);
  if (!extraction) {
    return { extracted: false, reconciliation: null };
  }

  // §8.1 step 3.
  await categorizeLineItems(extraction.lineItems, aiAdapter);

  // §8.1 step 4.
  const reconciliation = await reconcileReceipt(receiptId);

  return { extracted: true, reconciliation };
}

/**
 * §8.1 step 3: categorize each line item. Sequential + per-item try/catch, same
 * tolerance-for-partial-failure pattern as categorizeNewTransactions.ts — one
 * bad AI call must not abandon the rest of the receipt's line items
 * uncategorized.
 */
async function categorizeLineItems(
  lineItems: ReadonlyArray<{ id: string; name: string }>,
  aiAdapter?: AiAdapter,
): Promise<void> {
  for (const lineItem of lineItems) {
    try {
      await categorize(
        {
          kind: "line_item",
          id: lineItem.id,
          normalizedText: normalizeLineItemName(lineItem.name),
        },
        aiAdapter,
      );
    } catch (err) {
      console.error(`[receipts:processReceipt] failed to categorize line item ${lineItem.id}:`, err);
    }
  }
}

/**
 * Picks a receipt's pipeline up from wherever it stopped. This is what the
 * background queue runs, and what Retry runs, because a receipt can be left
 * mid-pipeline (a server restart, a failed first read):
 *
 *   unprocessed — nothing was extracted: run the whole pipeline.
 *   extracted   — the lines exist but the run was cut short: categorize only
 *                 the lines nothing has categorized yet (re-extracting would
 *                 create every line item a second time), then reconcile.
 *   anything else — already finished; nothing to do.
 */
export async function resumeReceiptProcessing(
  receiptId: string,
  aiAdapter?: AiAdapter,
): Promise<ProcessReceiptResult> {
  const receipt = await prisma.receipt.findUnique({
    where: { id: receiptId },
    include: { lineItems: true },
  });
  if (!receipt) return { extracted: false, reconciliation: null };

  if (receipt.status === "unprocessed") {
    return processReceipt(receiptId, aiAdapter);
  }
  if (receipt.status === "extracted") {
    await categorizeLineItems(
      receipt.lineItems.filter((lineItem) => lineItem.categorizedBy === null),
      aiAdapter,
    );
    return { extracted: true, reconciliation: await reconcileReceipt(receiptId) };
  }
  return { extracted: true, reconciliation: null };
}
