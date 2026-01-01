/**
 * Spending computation — docs/DESIGN.md §10.2, implemented EXACTLY as
 * specified. CLAUDE.md flags this as the #1 highest-risk area of Phase 5
 * (alongside Phase 2's dedup), so every branch here is deliberate and
 * mirrored by an exhaustive Vitest suite (__tests__/computeLineSpending.test.ts).
 *
 * spentCents for a BudgetLine in its BudgetMonth =
 *   (a) the signed net of POSTED Transactions assigned to this line
 *       (budgetLineId; see chargedCents.ts's spendCents: a debit adds its
 *       charge minus any recoup, a credit such as a refund or reversed fee
 *       subtracts), counted in the month it is marked for (countsTowardMonth:
 *       rent paid Oct 28 for November) or, by default, the month it posted in,
 *       whose linked Receipt (if any) is NOT status "reconciled" — checking
 *       the actual receipt relation/status rather than assuming a reconciled
 *       transaction never carries its own budgetLineId (it may; that's
 *       exactly the double-count trap this precedence rule prevents), PLUS
 *   (b) sum of lineTotalCents of ReceiptLineItems assigned to this line whose
 *       Receipt IS status "reconciled" and whose linked Transaction's
 *       postedDate falls in the SAME [start, end) range.
 *
 * remainingCents = plannedCents (+ sinkingBalanceCents if isSinkingFund) - spentCents.
 *
 * This precedence means a reconciled transaction contributes ZERO via path
 * (a) — only its receipt's line items count, via path (b), and only toward
 * whichever budget lines THOSE line items are individually assigned to
 * (which may differ from the transaction's own budgetLineId, and may span
 * multiple different budget lines for one receipt).
 */
import { prisma } from "@/server/db";
import { getMonthDateRange } from "@/server/import/dateUtils";
import { spendCents } from "./chargedCents";
import { sameLogicalLineIds } from "./logicalLine";

export interface LineSpending {
  spentCents: number;
  remainingCents: number;
}

export async function computeLineSpending(budgetLineId: string): Promise<LineSpending> {
  const line = await prisma.budgetLine.findUniqueOrThrow({
    where: { id: budgetLineId },
    include: { group: { include: { budgetMonth: true } } },
  });
  const { year, month } = line.group.budgetMonth;
  const { start, end } = getMonthDateRange(year, month);

  // "Assigned to this line" means assigned to ANY month's copy of it (see
  // logicalLine.ts): categorization always points at the latest month's copy, so
  // the charge's date, not which copy it points at, decides which month it counts in.
  const lineIds = await sameLogicalLineIds(prisma, budgetLineId);

  // (a) Posted transactions assigned to this line, in-month, EXCLUDING any
  // whose linked receipt has actually reconciled — checked via the real
  // relation/status per this phase's brief, not assumed from the transaction
  // row alone.
  const candidateTransactions = await prisma.transaction.findMany({
    where: {
      budgetLineId: { in: lineIds },
      status: "posted",
      // The month a charge counts in: the one it is marked for, else the one it
      // posted in (see countsTowardMonth.ts).
      OR: [
        { countsTowardMonth: null, postedDate: { gte: start, lt: end } },
        { countsTowardMonth: { gte: start, lt: end } },
      ],
      // One-off spending the household excluded (a honeymoon, a move) never
      // counts toward a line's spend. Filtered in the query rather than after
      // the fetch so an excluded row can't reach the reduce below by accident.
      excludedFromBudget: false,
    },
    include: { receipt: true },
  });
  const transactionSumCents = candidateTransactions
    .filter((transaction) => transaction.receipt === null || transaction.receipt.status !== "reconciled")
    .reduce((sum, transaction) => sum + spendCents(transaction), 0);

  // (b) Reconciled receipts' line items assigned to this line, whose parent
  // transaction's postedDate falls in the SAME month range. A ReceiptLineItem
  // with no reconciled receipt, or whose receipt's transaction posted outside
  // this range (e.g. purchased late one month, charge posts early the next),
  // is excluded by the relation filter below.
  const qualifyingLineItems = await prisma.receiptLineItem.findMany({
    where: {
      budgetLineId: { in: lineIds },
      receipt: {
        status: "reconciled",
        // The exclusion has to be applied on the PARENT TRANSACTION here too,
        // not just in path (a). Excluding a reconciled transaction otherwise
        // removes it from (a) while its receipt's line items keep counting via
        // (b) — the spend would look excluded on the transaction and still
        // land in the buckets, which is the exact double-count trap this
        // precedence rule exists to prevent, inverted.
        transaction: {
          excludedFromBudget: false,
          // Same month rule as path (a), applied to the receipt's parent charge.
          OR: [
            { countsTowardMonth: null, postedDate: { gte: start, lt: end } },
            { countsTowardMonth: { gte: start, lt: end } },
          ],
        },
      },
    },
  });
  const lineItemSumCents = qualifyingLineItems.reduce((sum, item) => sum + item.lineTotalCents, 0);

  const spentCents = transactionSumCents + lineItemSumCents;
  const plannedTotalCents = line.plannedCents + (line.isSinkingFund ? line.sinkingBalanceCents : 0);
  const remainingCents = plannedTotalCents - spentCents;

  return { spentCents, remainingCents };
}
