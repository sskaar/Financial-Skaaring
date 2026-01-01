// Review Queue screen (docs/DESIGN.md §9.3, Phase 3; extended in Phase 4 for
// receipts, §8). Deliberately minimal — this is a working-software
// checkpoint, not a polish pass (that's Phase 6). No client JS: collapsed
// "auto-sorted" sections are native <details>, and every action is a plain
// <form> bound to a Server Action.
import { CheckCircle2, ChevronDown, Link2, ListChecks, Receipt as ReceiptIcon } from "lucide-react";
import Link from "next/link";
import { AppNav } from "../AppNav";
import { ChargeAlertBanner } from "../ChargeAlertBanner";
import { defaultWatchPattern, findCoveringWatch, listWatches } from "@/server/budget/chargeWatch";
import {
  listAutoSorted,
  listAutoSortedLineItems,
  listCandidateTransactionsForManualLink,
  listCategoryPickerOptions,
  listPendingReview,
  listPendingReviewLineItems,
  listUnmatchedReceipts,
} from "@/server/categorization/reviewQueue";
import { buildCategoryGroups } from "@/server/categorization/groupedCategoryOptions";
import { listDeposits } from "@/server/categorization/deposits";
import { listTransfers } from "@/server/categorization/transfers";
import {
  acceptLineItemAction,
  acceptTransactionAction,
  changeLineItemCategoryAction,
  changeTransactionCategoryAction,
  linkReceiptToTransactionAction,
  setCountsTowardMonthAction,
} from "./actions";
import { CardReview, type ReviewCard } from "./CardReview";
import {
  countsTowardLabel,
  countsTowardOptions,
  selectedCountsTowardValue,
} from "@/server/budget/countsTowardOptions";

// Same rationale as src/app/page.tsx / src/app/settings/page.tsx: this reads
// live Prisma data every request and must never be baked into the PWA's
// precached static shell.
export const dynamic = "force-dynamic";

type PendingReviewRow = Awaited<ReturnType<typeof listPendingReview>>[number];
type PendingLineItemRow = Awaited<ReturnType<typeof listPendingReviewLineItems>>[number];
type UnmatchedReceiptRow = Awaited<ReturnType<typeof listUnmatchedReceipts>>[number];
type CandidateTransaction = Awaited<ReturnType<typeof listCandidateTransactionsForManualLink>>[number];
type CategoryPickerOptions = Awaited<ReturnType<typeof listCategoryPickerOptions>>;

/** Format integer cents as USD for display only (CLAUDE.md golden rule 4). */
function formatCents(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Current tentative category label — shared between Transaction rows and
 * ReceiptLineItem rows, which both carry the same `itemCategory`/`budgetLine`
 * shape once included via Prisma.
 */
function categoryLabel(item: {
  itemCategory: { name: string } | null;
  budgetLine: { name: string; group: { name: string } } | null;
}): string {
  if (item.itemCategory && item.budgetLine) {
    return `${item.budgetLine.group.name} / ${item.budgetLine.name} / ${item.itemCategory.name}`;
  }
  if (item.budgetLine) {
    return `${item.budgetLine.group.name} / ${item.budgetLine.name}`;
  }
  return "Uncategorized";
}

function confidenceLabel(confidence: number | null): string {
  if (confidence === null) return "—";
  return `${Math.round(confidence * 100)}%`;
}

/**
 * "What category is this tentatively in" chip — prefixed "Suggested:" so its
 * relationship to the Accept/Fix actions below is obvious at a glance: this
 * is a proposal to confirm or correct, not a settled fact. Neutral surface-2
 * fill since it's not a status pill.
 */
function CategoryChip({ item }: { item: Parameters<typeof categoryLabel>[0] }) {
  return (
    <span className="inline-flex items-center rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-ink-soft">
      Suggested: {categoryLabel(item)}
    </span>
  );
}

/**
 * Confidence status pill: `reviewed` is the authoritative "does this still
 * need a human decision" signal (§9.1 step 4 — it's already false whenever
 * confidence is below REVIEW_THRESHOLD or the item is genuinely
 * uncategorized), so a reviewed row reads as "confirmed" (good) and an
 * unreviewed one as "needs a look" (caution).
 */
function ConfidencePill({ reviewed, confidence }: { reviewed: boolean; confidence: number | null }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
        reviewed ? "bg-good-soft text-good" : "bg-caution-soft text-caution"
      }`}
    >
      Confidence: {confidenceLabel(confidence)}
    </span>
  );
}

function CategoryPickerOptionGroups({ categoryOptions }: { categoryOptions: CategoryPickerOptions }) {
  return (
    <>
      <optgroup label="Item categories">
        {categoryOptions.itemCategories.map((itemCategory) => (
          <option key={itemCategory.id} value={`item_category:${itemCategory.id}`}>
            {itemCategory.budgetLine.group.name} / {itemCategory.budgetLine.name} / {itemCategory.name}
          </option>
        ))}
      </optgroup>
      <optgroup label="Budget lines">
        {categoryOptions.budgetLines.map((budgetLine) => (
          <option key={budgetLine.id} value={`budget_line:${budgetLine.id}`}>
            {budgetLine.group.name} / {budgetLine.name}
          </option>
        ))}
      </optgroup>
    </>
  );
}

function TransactionRow({
  transaction,
  categoryOptions,
}: {
  transaction: PendingReviewRow;
  categoryOptions: CategoryPickerOptions;
}) {
  const hasCategory = transaction.budgetLine !== null;

  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col">
          <span className="text-sm font-medium text-ink">
            {transaction.merchant ?? transaction.normalizedDesc}
          </span>
          <span className="text-xs text-ink-soft">{formatDate(transaction.postedDate)}</span>
        </div>
        <span className="text-sm font-medium tabular-nums text-ink">
          {formatCents(transaction.amountCents)}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <CategoryChip item={transaction} />
        <ConfidencePill reviewed={transaction.reviewed} confidence={transaction.confidence} />
        {countsTowardLabel(transaction.countsTowardMonth) && (
          <span className="inline-flex items-center rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent">
            Counts toward {countsTowardLabel(transaction.countsTowardMonth)}
          </span>
        )}
      </div>

      {/*
        Rent paid on the 28th is November's rent, not October's. This says which
        month's spending the charge counts in, without touching its bank date.
      */}
      <details className="text-xs text-ink-soft">
        <summary className="cursor-pointer list-none underline [&::-webkit-details-marker]:hidden">
          Counts toward a different month…
        </summary>
        <form action={setCountsTowardMonthAction} className="mt-2 flex flex-wrap items-center gap-2">
          <input type="hidden" name="transactionId" value={transaction.id} />
          <select
            name="month"
            defaultValue={selectedCountsTowardValue(transaction.countsTowardMonth)}
            className="input"
            aria-label="Month this charge counts toward"
          >
            {countsTowardOptions(transaction.postedDate, transaction.countsTowardMonth).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button type="submit" className="btn btn-secondary btn-sm">
            Save
          </button>
        </form>
      </details>

      {/*
        Two distinctly-weighted actions, deliberately not side-by-side
        (the layout the household found confusing): Accept just marks this
        reviewed — a future transaction with this exact text still gets
        picked up automatically via history matching (§9.1 step 2), no rule
        created. The correction form below is the heavier action — it
        overrides the category AND upserts a standing CategorizationRule
        (§9.2) so this exact merchant auto-sorts correctly from now on. The
        "Wrong category?" lead-in and "Fix" label (replacing the old
        ambiguous "Save") make that a deliberate second step, not a sibling
        of Accept.

        Accept only ever appears once there IS a suggested category — an
        "Uncategorized" item has nothing to confirm, and accepting it as-is
        would silently and permanently exclude it from every budget line's
        spending (it has no budgetLineId to sum under, and a reviewed item
        drops out of this primary queue into the collapsed auto-sorted
        section, unlikely to be revisited). Picking a category via Fix below
        is the only way forward for one of these.
      */}
      {hasCategory ? (
        <form action={acceptTransactionAction}>
          <input type="hidden" name="transactionId" value={transaction.id} />
          <button
            type="submit"
            className="btn btn-primary"
          >
            <CheckCircle2 size={16} strokeWidth={2} />
            Looks right
          </button>
        </form>
      ) : (
        <p className="text-xs text-ink-soft">Category required.</p>
      )}

      <form action={changeTransactionCategoryAction} className="flex flex-wrap items-center gap-1.5">
        <input type="hidden" name="transactionId" value={transaction.id} />
        <span className="text-xs text-ink-soft">Wrong category?</span>
        <select
          name="category"
          defaultValue=""
          required
          className="min-h-11 min-w-0 flex-1 input"
        >
          <option value="" disabled>
            Select a category
          </option>
          <CategoryPickerOptionGroups categoryOptions={categoryOptions} />
        </select>
        <button
          type="submit"
          className="inline-flex min-h-11 items-center justify-center btn btn-secondary"
        >
          Fix
        </button>
      </form>
    </li>
  );
}

function LineItemRow({
  lineItem,
  categoryOptions,
}: {
  lineItem: PendingLineItemRow;
  categoryOptions: CategoryPickerOptions;
}) {
  const hasCategory = lineItem.budgetLine !== null;

  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col">
          <span className="text-sm font-medium text-ink">{lineItem.name}</span>
          <span className="text-xs text-ink-soft">
            {lineItem.receipt.merchant ?? "Receipt"}
            {lineItem.receipt.purchaseDate ? ` · ${formatDate(lineItem.receipt.purchaseDate)}` : ""}
            {" · "}
            <Link href={`/receipts/${lineItem.receiptId}`} className="text-accent underline">
              view receipt
            </Link>
          </span>
        </div>
        <span className="text-sm font-medium tabular-nums text-ink">
          {formatCents(lineItem.lineTotalCents)}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <CategoryChip item={lineItem} />
        <ConfidencePill reviewed={lineItem.reviewed} confidence={lineItem.confidence} />
      </div>

      {/* Same Accept/Fix split as TransactionRow, incl. the same no-category guard — see its comment. */}
      {hasCategory ? (
        <form action={acceptLineItemAction}>
          <input type="hidden" name="lineItemId" value={lineItem.id} />
          <button
            type="submit"
            className="btn btn-primary"
          >
            <CheckCircle2 size={16} strokeWidth={2} />
            Looks right
          </button>
        </form>
      ) : (
        <p className="text-xs text-ink-soft">Category required.</p>
      )}

      <form action={changeLineItemCategoryAction} className="flex flex-wrap items-center gap-1.5">
        <input type="hidden" name="lineItemId" value={lineItem.id} />
        <span className="text-xs text-ink-soft">Wrong category?</span>
        <select
          name="category"
          defaultValue=""
          required
          className="min-h-11 min-w-0 flex-1 input"
        >
          <option value="" disabled>
            Select a category
          </option>
          <CategoryPickerOptionGroups categoryOptions={categoryOptions} />
        </select>
        <button
          type="submit"
          className="inline-flex min-h-11 items-center justify-center btn btn-secondary"
        >
          Fix
        </button>
      </form>
    </li>
  );
}

/** Section headings for the manual-link picker, in the order listCandidateTransactionsForManualLink ranks them. */
const MANUAL_LINK_GROUPS: { relevance: "best" | "amount" | "store" | "other"; label: string }[] = [
  { relevance: "best", label: "Best matches (same store and amount)" },
  { relevance: "amount", label: "Same amount" },
  { relevance: "store", label: "Same store" },
  { relevance: "other", label: "Other charges" },
];

function UnmatchedReceiptRowView({
  receipt,
  candidates,
}: {
  receipt: UnmatchedReceiptRow;
  candidates: CandidateTransaction[];
}) {
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col">
          <span className="text-sm font-medium text-ink">{receipt.merchant ?? "Unknown merchant"}</span>
          <span className="text-xs text-ink-soft">
            {receipt.purchaseDate ? formatDate(receipt.purchaseDate) : "Unknown date"} ·{" "}
            {receipt.lineItems.length} item{receipt.lineItems.length === 1 ? "" : "s"} ·{" "}
            <Link href={`/receipts/${receipt.id}`} className="text-accent underline">
              view receipt
            </Link>
          </span>
        </div>
        <span className="text-sm font-medium tabular-nums text-ink">
          {receipt.totalCents !== null ? formatCents(receipt.totalCents) : "—"}
        </span>
      </div>
      {candidates.length === 0 ? (
        <p className="text-xs text-ink-soft">No charges available.</p>
      ) : (
        <form action={linkReceiptToTransactionAction} className="flex flex-wrap items-center gap-1.5">
          <input type="hidden" name="receiptId" value={receipt.id} />
          <select
            name="transactionId"
            defaultValue=""
            required
            className="input"
          >
            <option value="" disabled>
              Link to transaction…
            </option>
            {MANUAL_LINK_GROUPS.map((group) => {
              const inGroup = candidates.filter((t) => t.relevance === group.relevance);
              if (inGroup.length === 0) return null;
              return (
                <optgroup key={group.relevance} label={group.label}>
                  {inGroup.map((transaction) => (
                    <option key={transaction.id} value={transaction.id}>
                      {formatDate(transaction.postedDate)} · {transaction.merchant ?? transaction.normalizedDesc}{" "}
                      · {formatCents(transaction.amountCents)} · {transaction.account.name}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <button
            type="submit"
            className="inline-flex min-h-11 items-center justify-center btn btn-secondary"
          >
            Link
          </button>
        </form>
      )}
    </li>
  );
}

/** Contract's empty-state pattern (icon tile + headline + sentence), used per-section below since each of the three queues below empties independently as its own "nothing to do here" moment. */
function SectionEmptyState({ headline, body }: { headline: string; body: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-14 text-center">
      <div className="rounded-full bg-surface-2 p-3">
        <CheckCircle2 size={22} strokeWidth={2} className="text-ink-soft" />
      </div>
      <p className="font-semibold text-ink">{headline}</p>
      <p className="max-w-xs text-sm text-ink-soft">{body}</p>
    </div>
  );
}

export default async function ReviewPage() {
  const [
    pending,
    autoSorted,
    deposits,
    transfers,
    categoryOptions,
    pendingLineItems,
    autoSortedLineItems,
    unmatchedReceipts,
  ] = await Promise.all([
      listPendingReview(),
      listAutoSorted(),
      listDeposits(),
      listTransfers(),
      listCategoryPickerOptions(),
      listPendingReviewLineItems(),
      listAutoSortedLineItems(),
      listUnmatchedReceipts(),
    ]);

  const candidateLists = await Promise.all(
    unmatchedReceipts.map((receipt) => listCandidateTransactionsForManualLink(receipt)),
  );
  const candidatesByReceiptId = new Map(unmatchedReceipts.map((receipt, i) => [receipt.id, candidateLists[i]]));

  // Everything the card stack needs, flattened to plain serializable values
  // here rather than passed as Prisma rows — a Client Component boundary can
  // only take serializable props, and Date objects/decimal fields would have
  // to be formatted client-side anyway (losing this page's America/Chicago
  // formatting helpers).
  const categoryGroups = buildCategoryGroups(categoryOptions);
  const watches = await listWatches();
  const reviewCards: ReviewCard[] = pending.map((transaction) => ({
    id: transaction.id,
    merchant: transaction.merchant ?? transaction.normalizedDesc,
    postedDate: formatDate(transaction.postedDate),
    amountLabel: formatCents(transaction.amountCents),
    chargeCents: Math.abs(transaction.amountCents),
    // A recoup only applies to a debit that isn't split by a reconciled receipt
    // (see recoup.ts) — don't offer the tab where it would be refused.
    canRecoup: transaction.amountCents < 0 && transaction.receipt?.status !== "reconciled",
    recoupCents: transaction.recoupCents,
    // "Alert if charged again" is offered on charges only, never deposits.
    canWatch: transaction.amountCents < 0,
    watchPattern: defaultWatchPattern(transaction),
    watchId: findCoveringWatch(watches, transaction.normalizedDesc)?.id ?? null,
    suggestedPath: transaction.budgetLine ? categoryLabel(transaction) : null,
    confidenceLabel: confidenceLabel(transaction.confidence),
  }));

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 bg-surface px-4 pt-6 pb-28">
      <AppNav active="review" />
      <ChargeAlertBanner />
      <header className="flex flex-col gap-1">
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">Review Queue</h1>
      </header>

      {/*
        Card review (§9.3): the primary way through the transaction queue —
        one card at a time instead of 74 rows each carrying their own
        45-option picker. The row list below is kept as the fallback for
        anyone who'd rather scan everything at once, and it's still the only
        path for receipt line items and receipt linking.
      */}
      <CardReview cards={reviewCards} groups={categoryGroups} />

      <details open className="group flex flex-col gap-3 card p-5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-display text-lg font-extrabold text-ink marker:hidden [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-2">
            <ListChecks size={20} strokeWidth={2} className="text-ink-soft" />
            Transactions
          </span>
          <ChevronDown size={18} strokeWidth={2} className="text-ink-soft transition-transform group-open:rotate-180" />
        </summary>
        {pending.length === 0 ? (
          <SectionEmptyState
            headline="All caught up on transactions"
            body="No transactions to review."
          />
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {pending.map((transaction) => (
              <TransactionRow
                key={transaction.id}
                transaction={transaction}
                categoryOptions={categoryOptions}
              />
            ))}
          </ul>
        )}
      </details>

      <section className="flex flex-col gap-3 card p-5">
        <h2 className="flex items-center gap-2 font-display text-lg font-extrabold text-ink">
          <ReceiptIcon size={20} strokeWidth={2} className="text-ink-soft" />
          Receipt Line Items
        </h2>
        {pendingLineItems.length === 0 ? (
          <SectionEmptyState
            headline="All caught up on receipts"
            body="No receipt line items need review right now."
          />
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {pendingLineItems.map((lineItem) => (
              <LineItemRow key={lineItem.id} lineItem={lineItem} categoryOptions={categoryOptions} />
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3 card p-5">
        <h2 className="flex items-center gap-2 font-display text-lg font-extrabold text-ink">
          <Link2 size={20} strokeWidth={2} className="text-ink-soft" />
          Unmatched Receipts
        </h2>
        {unmatchedReceipts.length === 0 ? (
          <SectionEmptyState
            headline="Nothing to link"
            body="Every receipt has found its matching transaction."
          />
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {unmatchedReceipts.map((receipt) => (
              <UnmatchedReceiptRowView
                key={receipt.id}
                receipt={receipt}
                candidates={candidatesByReceiptId.get(receipt.id) ?? []}
              />
            ))}
          </ul>
        )}
      </section>

      {autoSorted.length > 0 && (
        <details className="group card">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
            {autoSorted.length} transaction{autoSorted.length === 1 ? "" : "s"} auto-sorted
            <ChevronDown
              size={18}
              strokeWidth={2}
              className="shrink-0 text-ink-soft transition-transform group-open:rotate-180"
            />
          </summary>
          <ul className="flex flex-col divide-y divide-line border-t border-line px-4">
            {autoSorted.map((transaction) => (
              <TransactionRow
                key={transaction.id}
                transaction={transaction}
                categoryOptions={categoryOptions}
              />
            ))}
          </ul>
        </details>
      )}

      {/*
        Deposits (paychecks, Zelle, interest, fee reversals) aren't spending, so
        they skip review — see server/categorization/deposits.ts. Listed here so
        they stay visible without ever needing a decision.
      */}
      {deposits.length > 0 && (
        <details className="group card">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
            {deposits.length} deposit{deposits.length === 1 ? "" : "s"}
            <ChevronDown
              size={18}
              strokeWidth={2}
              className="shrink-0 text-ink-soft transition-transform group-open:rotate-180"
            />
          </summary>
          <ul className="flex flex-col divide-y divide-line border-t border-line px-4">
            {deposits.map((deposit) => (
              <li key={deposit.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-semibold text-ink">
                    {deposit.merchant ?? deposit.normalizedDesc}
                  </span>
                  <span className="text-xs text-ink-soft">{formatDate(deposit.postedDate)}</span>
                </span>
                <span className="font-display font-extrabold tabular-nums text-good-dark">
                  {formatCents(deposit.amountCents)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {/*
        Money moved between the household's own accounts (savings to checking, a
        card payment) is neither spending nor income — see
        server/categorization/transfers.ts. Both legs are listed so the movement
        stays visible, with nothing to decide.
      */}
      {transfers.length > 0 && (
        <details className="group card">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
            {Math.ceil(transfers.length / 2)} transfer{transfers.length <= 2 ? "" : "s"} between accounts
            <ChevronDown
              size={18}
              strokeWidth={2}
              className="shrink-0 text-ink-soft transition-transform group-open:rotate-180"
            />
          </summary>
          <ul className="flex flex-col divide-y divide-line border-t border-line px-4">
            {transfers.map((leg) => (
              <li key={leg.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-semibold text-ink">{leg.account.name}</span>
                  <span className="truncate text-xs text-ink-soft">
                    {formatDate(leg.postedDate)} · {leg.normalizedDesc}
                  </span>
                </span>
                <span className="font-display font-extrabold tabular-nums text-ink">
                  {formatCents(leg.amountCents)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {autoSortedLineItems.length > 0 && (
        <details className="group card">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
            {autoSortedLineItems.length} receipt line item{autoSortedLineItems.length === 1 ? "" : "s"}{" "}
            auto-sorted — tap to review
            <ChevronDown
              size={18}
              strokeWidth={2}
              className="shrink-0 text-ink-soft transition-transform group-open:rotate-180"
            />
          </summary>
          <ul className="flex flex-col divide-y divide-line border-t border-line px-4">
            {autoSortedLineItems.map((lineItem) => (
              <LineItemRow key={lineItem.id} lineItem={lineItem} categoryOptions={categoryOptions} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
