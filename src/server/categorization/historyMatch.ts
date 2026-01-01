/**
 * History match — docs/DESIGN.md §9.1 step 2 ("sort it like last time"). If
 * no rule matched, look for a prior *categorized* item sharing the exact
 * same normalized text and reuse its categorization at
 * `CONFIDENCE_HISTORY`.
 *
 * Transactions only for now: matches on the exact `normalizedDesc` of a
 * prior categorized (`categorizedBy` not null) Transaction. §9.1's
 * "near-identical item name" wording for ReceiptLineItems is not
 * algorithmically specified anywhere in the spec, and no ReceiptLineItem
 * rows exist until Phase 4 — inventing a fuzzy-match algorithm now would be
 * guessing around that gap rather than implementing it, so this is a
 * documented future gap: Phase 4 must decide how line-item history matching
 * works (exact vs. fuzzy, and how a normalized item name gets stored/queried
 * for ReceiptLineItem, which has no persisted normalized-name column today).
 */
import { prisma } from "@/server/db";
import { CONFIDENCE_HISTORY } from "./constants";

export interface HistoryMatchResult {
  itemCategoryId: string | null;
  budgetLineId: string;
  confidence: number;
}

export async function findTransactionHistoryMatch(
  normalizedDesc: string,
): Promise<HistoryMatchResult | null> {
  const prior = await prisma.transaction.findFirst({
    where: {
      normalizedDesc,
      categorizedBy: { not: null },
      budgetLineId: { not: null },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!prior || !prior.budgetLineId) {
    return null;
  }
  return {
    itemCategoryId: prior.itemCategoryId,
    budgetLineId: prior.budgetLineId,
    confidence: CONFIDENCE_HISTORY,
  };
}
