/**
 * Deposits (credits: paychecks, Zelle from a friend, interest, fee reversals)
 * are not spending, so they have no business in the Review Queue. The
 * categorizer only knows spending categories: asked about a paycheck, the AI
 * had nothing to pick, the item stayed uncategorized, and an uncategorized item
 * always lands in review — where, with no category, it couldn't even be
 * accepted. So a deposit skips the categorizer entirely and is recorded as
 * reviewed, with `categorizedBy: "deposit"` as its provenance (the column is a
 * free string; §6 lists the values).
 *
 * It keeps no budget line, so it counts toward no category's spending, and it is
 * still visible: the Review page lists deposits in their own collapsed section,
 * and income matching (§10.3) reads them from the Transaction table regardless.
 */
import { prisma } from "@/server/db";

export const DEPOSIT_PROVENANCE = "deposit";

/** True for money coming in. Credits are stored positive (§6). */
export function isDeposit(transaction: { amountCents: number }): boolean {
  return transaction.amountCents > 0;
}

/** Records one transaction as a reviewed deposit with no budget line. */
export async function markAsDeposit(transactionId: string): Promise<void> {
  await prisma.transaction.update({
    where: { id: transactionId },
    data: {
      budgetLineId: null,
      itemCategoryId: null,
      confidence: 1,
      categorizedBy: DEPOSIT_PROVENANCE,
      reviewed: true,
    },
  });
}

/**
 * One-time cleanup for deposits that were imported before this existed and are
 * stuck in review: unreviewed credits with no category. Anything the household
 * already categorized (reviewed, or holding a budget line) is left exactly as
 * they chose it. Returns how many were moved.
 */
export async function backfillDeposits(): Promise<number> {
  const result = await prisma.transaction.updateMany({
    where: {
      amountCents: { gt: 0 },
      reviewed: false,
      budgetLineId: null,
      excludedFromBudget: false,
    },
    data: { confidence: 1, categorizedBy: DEPOSIT_PROVENANCE, reviewed: true },
  });
  return result.count;
}

/** Deposits for the Review page's collapsed list, newest first. */
export async function listDeposits() {
  return prisma.transaction.findMany({
    where: { categorizedBy: DEPOSIT_PROVENANCE, excludedFromBudget: false },
    orderBy: { postedDate: "desc" },
    select: { id: true, postedDate: true, merchant: true, normalizedDesc: true, amountCents: true },
  });
}
