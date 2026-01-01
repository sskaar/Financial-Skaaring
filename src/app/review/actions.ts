"use server";

/**
 * Thin Server Action wrappers around src/server/categorization/ (CLAUDE.md's
 * "each module = pure, unit-tested functions + a thin route/action wrapper"
 * convention). No categorization business logic lives here.
 *
 * Phase 4 (docs/DESIGN.md §8) adds the ReceiptLineItem/Receipt half: accept
 * /change actions for line items reuse the EXISTING applyUserCorrection
 * (kind: "line_item") unchanged, and a manual receipt<->transaction linking
 * action for the unmatched-receipts section.
 */
import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db";
import { acceptReviewItem } from "@/server/categorization/acceptReviewItem";
import { applyUserCorrection } from "@/server/categorization/applyUserCorrection";
import { parseCategoryChoiceKey } from "@/server/categorization/groupedCategoryOptions";
import type { ChosenCategory } from "@/server/categorization/types";
import { parseDollarsToCents } from "@/server/budget/plannedAmount";
import { setRecoup } from "@/server/budget/recoup";
import { setCountsTowardMonth } from "@/server/budget/countsTowardMonth";
import { excludeTransaction } from "@/server/budget/excludeTransaction";
import { normalizeLineItemName } from "@/server/receipts/normalizeLineItem";
import { manuallyLinkReceipt } from "@/server/receipts/reconciliation";

/**
 * One-tap accept (§9.3): reviewed=true only, no category change. No-ops for
 * an item with no category at all — see acceptReviewItem.ts's header.
 */
export async function acceptTransactionAction(formData: FormData): Promise<void> {
  const transactionId = formData.get("transactionId");
  if (typeof transactionId !== "string" || transactionId.length === 0) return;

  await acceptReviewItem({ kind: "transaction", id: transactionId });
  revalidatePath("/review");
}

/** One-tap change (§9.3): category picker -> applyUserCorrection (§9.2). */
export async function changeTransactionCategoryAction(formData: FormData): Promise<void> {
  const transactionId = formData.get("transactionId");
  const choiceKey = formData.get("category");
  if (
    typeof transactionId !== "string" ||
    transactionId.length === 0 ||
    typeof choiceKey !== "string" ||
    choiceKey.length === 0
  ) {
    return;
  }

  const category = parseCategoryChoiceKey(choiceKey);
  if (!category) return;

  const transaction = await prisma.transaction.findUnique({ where: { id: transactionId } });
  if (!transaction) return;

  await applyUserCorrection({
    target: {
      kind: "transaction",
      id: transaction.id,
      normalizedText: transaction.normalizedDesc,
    },
    category,
  });
  revalidatePath("/review");
}

/**
 * One-tap accept (§9.3) for a ReceiptLineItem: reviewed=true only, no
 * category change. No-ops for an item with no category at all — see
 * acceptReviewItem.ts's header.
 */
export async function acceptLineItemAction(formData: FormData): Promise<void> {
  const lineItemId = formData.get("lineItemId");
  if (typeof lineItemId !== "string" || lineItemId.length === 0) return;

  await acceptReviewItem({ kind: "line_item", id: lineItemId });
  revalidatePath("/review");
}

/** One-tap change (§9.3) for a ReceiptLineItem: category picker -> applyUserCorrection (§9.2). */
export async function changeLineItemCategoryAction(formData: FormData): Promise<void> {
  const lineItemId = formData.get("lineItemId");
  const choiceKey = formData.get("category");
  if (
    typeof lineItemId !== "string" ||
    lineItemId.length === 0 ||
    typeof choiceKey !== "string" ||
    choiceKey.length === 0
  ) {
    return;
  }

  const category = parseCategoryChoiceKey(choiceKey);
  if (!category) return;

  const lineItem = await prisma.receiptLineItem.findUnique({ where: { id: lineItemId } });
  if (!lineItem) return;

  await applyUserCorrection({
    target: {
      kind: "line_item",
      id: lineItem.id,
      // Recomputed from `name`, never stored — see normalizeLineItem.ts's
      // header for why this must exactly match processReceipt.ts's initial
      // categorize() call so the upserted CategorizationRule pattern lines
      // up with future matches.
      normalizedText: normalizeLineItemName(lineItem.name),
    },
    category,
  });
  revalidatePath("/review");
}

export type CardReviewResult = { ok: true } | { ok: false; error: string };

/**
 * One card's decision in the card review flow (docs/DESIGN.md §9.3).
 *
 * Same two underlying operations the row-based UI uses, chosen by whether the
 * household changed the category before accepting:
 *   - no change  -> acceptReviewItem (reviewed=true, no rule created)
 *   - changed    -> applyUserCorrection (§9.2: overrides AND upserts a rule)
 * Keeping that distinction is the point — accepting a suggestion must not
 * create a standing rule, or every confirmed guess would harden into one.
 *
 * Deliberately does NOT call revalidatePath: this fires once per card, and
 * revalidating mid-stack would re-render the page underneath the open card
 * stack on every card. `finishCardReviewAction` revalidates once at the end.
 *
 * Returns a result object instead of throwing so the client can surface a
 * failed card inline and keep the session going, rather than an unhandled
 * rejection tearing down the whole stack.
 */
export async function reviewCardAction(input: {
  transactionId: string;
  /** Omitted = keep the suggested category as-is. */
  categoryKey?: string;
  /**
   * Whether to save a standing rule for this merchant.
   *   - with `categoryKey`: a correction creates a rule by default (§9.2);
   *     pass `false` to opt out (e.g. Target, which spans many categories).
   *   - without `categoryKey`: accepting creates no rule unless this is `true`,
   *     which teaches the transaction's current category.
   */
  makeRule?: boolean;
}): Promise<CardReviewResult> {
  const { transactionId, categoryKey, makeRule } = input;
  if (typeof transactionId !== "string" || transactionId.length === 0) {
    return { ok: false, error: "Missing transaction." };
  }

  try {
    // Plain accept: reviewed=true and nothing else. The default, and the
    // reason it's the default — silently turning every confirmed guess into a
    // standing rule would let one careless tap misdirect that merchant
    // forever.
    if (!categoryKey && !makeRule) {
      await acceptReviewItem({ kind: "transaction", id: transactionId });
      return { ok: true };
    }

    const transaction = await prisma.transaction.findUnique({ where: { id: transactionId } });
    if (!transaction) return { ok: false, error: "Transaction not found." };

    let category: ChosenCategory | null;
    if (categoryKey) {
      category = parseCategoryChoiceKey(categoryKey);
      if (!category) return { ok: false, error: "Unrecognized category." };
    } else {
      // "Accept AND make a rule": teach the category the transaction ALREADY
      // has. Reusing applyUserCorrection rather than writing a second
      // rule-upsert path means both routes create rules identically — the
      // category value is simply re-applied unchanged.
      category = currentCategoryOf(transaction);
      if (!category) {
        return { ok: false, error: "Nothing to make a rule from — pick a category first." };
      }
    }

    await applyUserCorrection({
      target: {
        kind: "transaction",
        id: transaction.id,
        normalizedText: transaction.normalizedDesc,
      },
      category,
      // A changed category keeps §9.2's default (rule on); only an explicit
      // `makeRule: false` opts out.
      createRule: makeRule !== false,
    });
    return { ok: true };
  } catch (err) {
    console.error(`[review:card] failed on transaction ${transactionId}:`, err);
    return { ok: false, error: err instanceof Error ? err.message : "Could not save that decision." };
  }
}

/**
 * Save a charge's recoup amount from the review card's side tab. `dollars` is the
 * raw input string; blank means "no recoup" (clears it). All the rules live in
 * setRecoup (server/budget/recoup.ts). No per-card revalidation, same as the
 * other card actions — `finishCardReviewAction` does it once at the end.
 */
export async function setRecoupAction(
  transactionId: string,
  dollars: string,
): Promise<{ ok: true; recoupCents: number } | { ok: false; error: string }> {
  let recoupCents: number;
  try {
    recoupCents = dollars.trim() === "" ? 0 : parseDollarsToCents(dollars);
  } catch {
    return { ok: false, error: "Enter the recoup as dollars, like 300 or 300.50." };
  }
  try {
    const result = await setRecoup({ transactionId, recoupCents });
    return result.ok ? { ok: true, recoupCents } : result;
  } catch (err) {
    console.error(`[review:recoup] failed on transaction ${transactionId}:`, err);
    return { ok: false, error: "Could not save that recoup." };
  }
}

/**
 * Take a one-off charge (wedding, move, medical) out of the budget from the review
 * card's Exclude tab. Rules live in excludeTransaction; like the other card
 * actions it doesn't revalidate per card — `finishCardReviewAction` does.
 */
export async function excludeTransactionAction(transactionId: string): Promise<CardReviewResult> {
  try {
    return await excludeTransaction({ transactionId });
  } catch (err) {
    console.error(`[review:exclude] failed on transaction ${transactionId}:`, err);
    return { ok: false, error: "Could not exclude that one." };
  }
}

/**
 * "Counts toward" month from a transaction row: rent paid Oct 28 for November, so
 * it counts in November's spending. Blank puts it back in the month it posted. The
 * rules live in setCountsTowardMonth.
 */
export async function setCountsTowardMonthAction(formData: FormData): Promise<void> {
  const transactionId = formData.get("transactionId");
  const month = formData.get("month");
  if (typeof transactionId !== "string" || transactionId.length === 0) return;

  await setCountsTowardMonth({ transactionId, month: typeof month === "string" ? month : null });
  revalidatePath("/review");
  revalidatePath("/");
  revalidatePath("/budget");
}

/**
 * Skip in the card review: the transaction stays unreviewed but is sent to the
 * bottom of the queue (listPendingReview sorts on `skippedAt`). Like
 * `reviewCardAction`, it doesn't revalidate per card — `finishCardReviewAction`
 * does that once when the session ends.
 */
export async function skipReviewAction(transactionId: string): Promise<CardReviewResult> {
  if (typeof transactionId !== "string" || transactionId.length === 0) {
    return { ok: false, error: "Missing transaction." };
  }
  try {
    await prisma.transaction.update({
      where: { id: transactionId },
      data: { skippedAt: new Date() },
    });
    return { ok: true };
  } catch (err) {
    console.error(`[review:skip] failed on transaction ${transactionId}:`, err);
    return { ok: false, error: err instanceof Error ? err.message : "Could not skip that one." };
  }
}

/**
 * The category a transaction is already sitting in, as a ChosenCategory.
 * Prefers the finer ItemCategory when there is one, matching how the picker
 * presents the two levels. Null when it has no category at all — there is
 * nothing to turn into a rule.
 */
function currentCategoryOf(transaction: {
  itemCategoryId: string | null;
  budgetLineId: string | null;
}): ChosenCategory | null {
  if (transaction.itemCategoryId) {
    return { type: "item_category", itemCategoryId: transaction.itemCategoryId };
  }
  if (transaction.budgetLineId) {
    return { type: "budget_line", budgetLineId: transaction.budgetLineId };
  }
  return null;
}

/**
 * Called once when the household leaves the card stack — the single
 * revalidation for however many cards were decided, so the Review Queue and
 * the dashboard totals both reflect the whole session.
 */
export async function finishCardReviewAction(): Promise<void> {
  revalidatePath("/review");
  revalidatePath("/");
  revalidatePath("/budget");
}

/**
 * Manual receipt<->transaction linking (docs/DESIGN.md §8.1 step 4's
 * "surface in Review Queue for manual linking") for a Receipt that automated
 * reconciliation left `"unmatched"`.
 */
export async function linkReceiptToTransactionAction(formData: FormData): Promise<void> {
  const receiptId = formData.get("receiptId");
  const transactionId = formData.get("transactionId");
  if (
    typeof receiptId !== "string" ||
    receiptId.length === 0 ||
    typeof transactionId !== "string" ||
    transactionId.length === 0
  ) {
    return;
  }

  await manuallyLinkReceipt(receiptId, transactionId);
  revalidatePath("/review");
  revalidatePath(`/receipts/${receiptId}`);
}
