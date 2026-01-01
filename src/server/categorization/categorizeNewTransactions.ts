/**
 * Orchestration glue between the bank sync (src/server/plaid/) and the
 * categorization engine — DESIGN.md §1.2's "automated first, reviewable
 * always": a freshly synced transaction should already have a best-effort
 * category by the time the user looks at it.
 *
 * Deliberately NOT called from inside the sync's dedup algorithm itself: that
 * algorithm is pure and unit-tested, and wiring an AiAdapter call into it
 * would make its tests require a fake adapter or silently attempt a real
 * Anthropic API call. This lives one layer up, keeping the only
 * non-deterministic/networked piece (categorize()'s AI fallback) behind a
 * thin, separately-testable seam. Its production caller is
 * src/server/plaid/syncTransactions.ts, right after a sync pass inserts new
 * Transaction rows.
 */
import { prisma } from "@/server/db";
import { categorize } from "./categorize";
import { isDeposit, markAsDeposit } from "./deposits";
import { markTransferPairs, TRANSFER_PROVENANCE } from "./transfers";

/**
 * Categorizes every transaction id in `transactionIds` (expected to be the
 * ids of newly-inserted rows only, NOT pending->posted upgrades, which already preserve their
 * prior categorization per §7.4 step 6). Runs sequentially and tolerates
 * per-item failure so one bad AI call can't abort the rest of the batch.
 */
export async function categorizeNewTransactions(transactionIds: string[]): Promise<void> {
  // Pair up transfers between the household's own accounts FIRST, over every
  // undecided transaction (the two legs can arrive in different syncs), so a
  // transfer's withdrawal never reaches the AI or the Review Queue as spending.
  try {
    await markTransferPairs();
  } catch (err) {
    console.error("[categorization] transfer pairing failed:", err);
  }

  for (const id of transactionIds) {
    try {
      const transaction = await prisma.transaction.findUnique({ where: { id } });
      if (!transaction) continue;
      // Already recorded as one leg of an own-account transfer (see transfers.ts).
      if (transaction.categorizedBy === TRANSFER_PROVENANCE) continue;
      // A deposit isn't spending: no AI call, no review (see deposits.ts).
      if (isDeposit(transaction)) {
        await markAsDeposit(transaction.id);
        continue;
      }
      await categorize({
        kind: "transaction",
        id: transaction.id,
        normalizedText: transaction.normalizedDesc,
      });
    } catch (err) {
      console.error(`[categorization] failed to categorize transaction ${id}:`, err);
    }
  }
}
