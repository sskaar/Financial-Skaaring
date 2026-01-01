/**
 * "Looks right" accept action (docs/DESIGN.md §9.3) for a Transaction or
 * ReceiptLineItem sitting in the Review Queue — marks it reviewed without
 * changing its category.
 *
 * Refuses to do that when the item has no budgetLineId at all. categorize.ts's
 * persist() step deliberately leaves a genuinely-uncategorized item
 * reviewed=false ("always needs review regardless of the number attached to
 * it") specifically so a human either confirms an existing suggestion or
 * picks one via the "Fix" category picker — never so a human can tap "Looks
 * right" on a row literally labeled "Suggested: Uncategorized" and bury it.
 * Once reviewed=true, the item drops out of the primary queue into the
 * collapsed "auto-sorted" section, and computeLineSpending.ts (§10.2) only
 * ever sums items that carry a budgetLineId — so accepting it that way would
 * silently and permanently exclude it from every budget line's spending, with
 * no path back except finding it again in that collapsed section.
 */
import { prisma } from "@/server/db";

export interface AcceptReviewItemTarget {
  kind: "transaction" | "line_item";
  id: string;
}

/** Returns false (no-op — item left untouched) when the item has no budgetLineId. */
export async function acceptReviewItem(target: AcceptReviewItemTarget): Promise<boolean> {
  if (target.kind === "transaction") {
    const transaction = await prisma.transaction.findUniqueOrThrow({ where: { id: target.id } });
    if (transaction.budgetLineId === null) return false;
    await prisma.transaction.update({ where: { id: target.id }, data: { reviewed: true } });
    return true;
  }

  const lineItem = await prisma.receiptLineItem.findUniqueOrThrow({ where: { id: target.id } });
  if (lineItem.budgetLineId === null) return false;
  await prisma.receiptLineItem.update({ where: { id: target.id }, data: { reviewed: true } });
  return true;
}
