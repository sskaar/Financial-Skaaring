/**
 * Review Queue queries (docs/DESIGN.md §9.3). Sorted lowest-confidence-first,
 * then newest — pure DB queries, no business logic, so the Review Queue page
 * (src/app/review/) stays a thin route wrapper per CLAUDE.md's module
 * convention.
 *
 * Phase 3 scope was Transactions only. Phase 4 (docs/DESIGN.md §8) adds two
 * more queue sources, kept as their own parallel lists/sections rather than
 * interleaved into one heterogeneous feed — each still independently sorted
 * lowest-confidence-first (reusing the same sort strategy), just rendered
 * under its own heading in src/app/review/page.tsx since a receipt line item
 * needs different context (its parent receipt's merchant/date) than a
 * transaction does:
 *   - `listPendingReviewLineItems` / `listAutoSortedLineItems`: reviewed=false
 *     / reviewed=true ReceiptLineItems, exactly mirroring
 *     listPendingReview/listAutoSorted below.
 *   - `listUnmatchedReceipts` + `listCandidateTransactionsForManualLink`:
 *     Receipts that failed automated reconciliation (§8.1 step 4) and need a
 *     human to pick the matching Transaction.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { latestBudgetMonthId } from "@/server/budget/latestMonth";
import { DEPOSIT_PROVENANCE } from "./deposits";
import { PLACEHOLDER_PROVENANCE } from "@/server/budget/placeholders";
import { fuzzyMerchantMatch, isAmountWithinTipBand } from "@/server/receipts/reconciliation";
import { TRANSFER_PROVENANCE } from "./transfers";

const reviewQueueInclude = {
  itemCategory: true,
  budgetLine: { include: { group: true } },
  // The review card's recoup tab is only offered when no reconciled receipt
  // already splits the charge (see budget/recoup.ts).
  receipt: true,
} as const;

/**
 * §9.3: main queue — needs a human decision.
 *
 * Excluded one-off spending is filtered out: a transaction the household has
 * deliberately kept out of the budget has no category decision left to make,
 * and leaving it here would keep asking about a trip they already closed out.
 */
export async function listPendingReview() {
  return prisma.transaction.findMany({
    where: { reviewed: false, excludedFromBudget: false },
    // Skipped transactions go to the bottom (never-skipped first, then the
    // longest-ago skip first, so the latest skip is last), then the §9.3 order.
    orderBy: [
      { skippedAt: { sort: "asc", nulls: "first" } },
      { confidence: "asc" },
      { createdAt: "desc" },
    ],
    include: reviewQueueInclude,
  });
}

/** §9.3: "N items auto-sorted — tap to review" collapsed section. */
export async function listAutoSorted() {
  return prisma.transaction.findMany({
    where: {
      reviewed: true,
      excludedFromBudget: false,
      // Deposits and transfers have their own lists (deposits.ts, transfers.ts);
      // "not one of those" has to allow NULL explicitly, since SQL's `<> 'x'` is
      // false for a NULL.
      OR: [
        { categorizedBy: null },
        { categorizedBy: { notIn: [DEPOSIT_PROVENANCE, TRANSFER_PROVENANCE] } },
      ],
    },
    orderBy: [{ confidence: "asc" }, { createdAt: "desc" }],
    include: reviewQueueInclude,
  });
}

/**
 * Category-picker options for the "change" action: every ItemCategory
 * (fine-grained) plus every BudgetLine (direct — for Rent/Electric-style
 * items with no applicable fine category), per the two-level design note.
 */
export async function listCategoryPickerOptions() {
  // Only the latest month's lines: each BudgetMonth carries its own copy of
  // every line, so an unscoped query lists "Phone" once per month. ItemCategory
  // rows are repointed to the newest month on roll-forward (§10.1), so they
  // still hang off a line in this set.
  const budgetMonthId = await latestBudgetMonthId();
  const [itemCategories, budgetLines] = await Promise.all([
    prisma.itemCategory.findMany({
      include: { budgetLine: { include: { group: true } } },
      orderBy: { name: "asc" },
    }),
    prisma.budgetLine.findMany({
      where: budgetMonthId ? { group: { budgetMonthId } } : { id: "" },
      include: { group: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return { itemCategories, budgetLines };
}

const lineItemReviewInclude = {
  itemCategory: true,
  budgetLine: { include: { group: true } },
  receipt: true,
} as const;

/**
 * §9.3 main queue, ReceiptLineItem half. ReceiptLineItem has no `createdAt`
 * column (docs/DESIGN.md §6), unlike Transaction — `id` (a cuid, which is
 * monotonically increasing at creation time) is used as the "then newest"
 * tiebreak instead, giving the same lowest-confidence-then-newest ordering
 * intent as `listPendingReview` without a schema change.
 */
export async function listPendingReviewLineItems() {
  return prisma.receiptLineItem.findMany({
    where: { reviewed: false },
    orderBy: [{ confidence: "asc" }, { id: "desc" }],
    include: lineItemReviewInclude,
  });
}

/** §9.3 "N items auto-sorted" collapsed section, ReceiptLineItem half. */
export async function listAutoSortedLineItems() {
  return prisma.receiptLineItem.findMany({
    where: { reviewed: true },
    orderBy: [{ confidence: "asc" }, { id: "desc" }],
    include: lineItemReviewInclude,
  });
}

/**
 * Receipts docs/DESIGN.md §8.1 step 4 couldn't automatically reconcile
 * (zero or multiple candidate transactions) — need a human to link manually.
 */
export async function listUnmatchedReceipts() {
  return prisma.receipt.findMany({
    where: { status: "unmatched" },
    orderBy: { createdAt: "desc" },
    include: { lineItems: true },
  });
}

const MANUAL_LINK_CANDIDATE_LIMIT = 80;
/** How many transactions are ranked; a household's whole history, with headroom. */
const MANUAL_LINK_SCAN_LIMIT = 2000;

/**
 * How likely a transaction is to be the one a receipt was paid with, best first:
 *   best   — amount fits (the receipt total, up to the tip allowance of §8.1) AND
 *            the store name matches
 *   amount — amount fits, store doesn't (or can't be compared)
 *   store  — store matches, amount doesn't
 *   other  — everything else
 */
export type ManualLinkRelevance = "best" | "amount" | "store" | "other";
const RELEVANCE_ORDER: Record<ManualLinkRelevance, number> = { best: 0, amount: 1, store: 2, other: 3 };

/**
 * The candidate transactions for manually linking an unmatched receipt
 * (docs/DESIGN.md §8.1 step 4), ranked by relevance (ManualLinkRelevance) so the
 * likely ones are on top instead of buried.
 *
 * This used to be "the 50 most recent transactions" whenever the receipt had no
 * extracted purchase date — so a receipt from August offered only November's
 * transactions and could never be linked to its own. Now every unlinked charge
 * is considered, whatever the date, and the date (when there is one) only breaks
 * ties. It does not decide the link: a human picks, and manuallyLinkReceipt
 * deliberately skips re-validation. Deposits are never candidates — a receipt is
 * paid for by a charge — and neither is a transaction already linked to a
 * DIFFERENT receipt (§6: the link is one-to-one).
 */
export async function listCandidateTransactionsForManualLink(receipt: {
  id: string;
  purchaseDate: Date | null;
  totalCents?: number | null;
  merchant?: string | null;
}) {
  const unlinkedCharges = await prisma.transaction.findMany({
    where: {
      amountCents: { lt: 0 },
      OR: [{ receipt: null }, { receipt: { id: receipt.id } }],
      // A placeholder estimate isn't a real charge; no receipt was paid with it.
      // ("not one" has to allow NULL explicitly, as elsewhere.)
      AND: [{ OR: [{ categorizedBy: null }, { categorizedBy: { not: PLACEHOLDER_PROVENANCE } }] }],
    },
    orderBy: { postedDate: "desc" },
    take: MANUAL_LINK_SCAN_LIMIT,
    include: { account: { select: { name: true } } },
  });

  const total = receipt.totalCents ?? null;
  const merchant = receipt.merchant ?? null;
  const purchaseTime = receipt.purchaseDate?.getTime() ?? null;

  const ranked = unlinkedCharges.map((transaction) => {
    const amountFits = total !== null && isAmountWithinTipBand(transaction.amountCents, total);
    const storeMatches =
      merchant !== null &&
      (fuzzyMerchantMatch(merchant, transaction.merchant) ||
        fuzzyMerchantMatch(merchant, transaction.normalizedDesc));
    const relevance: ManualLinkRelevance =
      amountFits && storeMatches ? "best" : amountFits ? "amount" : storeMatches ? "store" : "other";
    return {
      ...transaction,
      relevance,
      dateGap: purchaseTime === null ? 0 : Math.abs(transaction.postedDate.getTime() - purchaseTime),
      amountGap: total === null ? 0 : Math.abs(Math.abs(transaction.amountCents) - total),
    };
  });

  ranked.sort(
    (a, b) =>
      RELEVANCE_ORDER[a.relevance] - RELEVANCE_ORDER[b.relevance] ||
      a.dateGap - b.dateGap ||
      a.amountGap - b.amountGap ||
      b.postedDate.getTime() - a.postedDate.getTime(),
  );

  return ranked.slice(0, MANUAL_LINK_CANDIDATE_LIMIT).map(({ dateGap, amountGap, ...transaction }) => {
    void dateGap;
    void amountGap;
    return transaction;
  });
}
