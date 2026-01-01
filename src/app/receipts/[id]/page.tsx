// Receipt detail screen (docs/DESIGN.md §8.1 step 5 / §8.3): shows a
// reconciled receipt's line items grouped by budget line — proving the data
// model correctly supports "a reconciled receipt's spending is represented
// by its line items, not the parent transaction's single budgetLineId"
// without building Phase 5's full budget dashboard.
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import {
  getReceiptDetail,
  type ReceiptDetail,
  type ReceiptDetailLineItem,
} from "@/server/receipts/receiptQueries";
import { computeReceiptSumMismatch } from "@/server/receipts/sumCheck";
import { AppNav } from "../../AppNav";
import { ReceiptProcessingNotice } from "../ReceiptProcessingNotice";
import { PossibleTransactions } from "./PossibleTransactions";
import { DeleteReceiptButton } from "./DeleteReceiptButton";
import { receiptProcessingState } from "@/server/receipts/processingQueue";

export const dynamic = "force-dynamic";

function formatCents(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function confidenceLabel(confidence: number | null): string {
  if (confidence === null) return "—";
  return `${Math.round(confidence * 100)}%`;
}

function categoryLabel(item: ReceiptDetailLineItem): string {
  if (item.itemCategory && item.budgetLine) {
    return `${item.budgetLine.group.name} / ${item.budgetLine.name} / ${item.itemCategory.name}`;
  }
  if (item.budgetLine) {
    return `${item.budgetLine.group.name} / ${item.budgetLine.name}`;
  }
  return "Uncategorized";
}

function budgetLineGroupKey(item: ReceiptDetailLineItem): string {
  return item.budgetLineId ?? "uncategorized";
}

function budgetLineGroupLabel(item: ReceiptDetailLineItem): string {
  if (item.budgetLine) return `${item.budgetLine.group.name} / ${item.budgetLine.name}`;
  return "Uncategorized";
}

/** §8.1 step 5: group line items by their assigned budget line, not the parent transaction. */
function groupLineItemsByBudgetLine(lineItems: ReceiptDetailLineItem[]) {
  const groups = new Map<string, { label: string; items: ReceiptDetailLineItem[]; subtotalCents: number }>();
  for (const item of lineItems) {
    const key = budgetLineGroupKey(item);
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(item);
      existing.subtotalCents += item.lineTotalCents;
    } else {
      groups.set(key, { label: budgetLineGroupLabel(item), items: [item], subtotalCents: item.lineTotalCents });
    }
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
}

const STATUS_LABEL: Record<string, string> = {
  unprocessed: "Unprocessed",
  extracted: "Extracted",
  reconciled: "Reconciled",
  unmatched: "Unmatched",
};

function ReceiptSummary({ receipt }: { receipt: ReceiptDetail }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-ink-soft">
      <dt>Merchant</dt>
      <dd className="text-right">{receipt.merchant ?? "—"}</dd>
      <dt>Purchase date</dt>
      <dd className="text-right">{receipt.purchaseDate ? formatDate(receipt.purchaseDate) : "—"}</dd>
      <dt>Subtotal</dt>
      <dd className="text-right tabular-nums">
        {receipt.subtotalCents !== null ? formatCents(receipt.subtotalCents) : "—"}
      </dd>
      <dt>Tax</dt>
      <dd className="text-right tabular-nums">
        {receipt.taxCents !== null ? formatCents(receipt.taxCents) : "—"}
      </dd>
      <dt>Tip</dt>
      <dd className="text-right tabular-nums">
        {receipt.tipCents !== null ? formatCents(receipt.tipCents) : "—"}
      </dd>
      <dt className="font-semibold text-ink">Total</dt>
      <dd className="text-right font-semibold tabular-nums text-ink">
        {receipt.totalCents !== null ? formatCents(receipt.totalCents) : "—"}
      </dd>
    </dl>
  );
}

export default async function ReceiptDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const receipt = await getReceiptDetail(id);
  if (!receipt) {
    notFound();
  }

  const sumCheck = computeReceiptSumMismatch({
    lineItems: receipt.lineItems,
    taxCents: receipt.taxCents,
    tipCents: receipt.tipCents,
    totalCents: receipt.totalCents,
  });
  const groups = groupLineItemsByBudgetLine(receipt.lineItems);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 bg-surface px-4 pt-6 pb-28">
      <AppNav active="receipts" />
      <header className="flex flex-col gap-1">
        <Link
          href="/receipts"
          className="inline-flex items-center gap-1 text-xs font-medium text-accent underline"
        >
          <ArrowLeft size={12} strokeWidth={2} />
          All receipts
        </Link>
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">
          {receipt.merchant ?? "Receipt"}
        </h1>
        <p className="text-sm text-ink-soft">{STATUS_LABEL[receipt.status] ?? receipt.status}</p>
      </header>

      <ReceiptProcessingNotice receipt={receipt} />

      {/* eslint-disable-next-line @next/next/no-img-element -- served through a private, server-gated route, not a static public asset */}
      <img
        src={`/api/receipts/${receipt.id}/image`}
        alt={`Receipt from ${receipt.merchant ?? "unknown merchant"}`}
        className="max-h-96 w-full rounded-2xl border border-line object-contain"
      />

      <section className="flex flex-col gap-2 card p-5">
        <ReceiptSummary receipt={receipt} />
      </section>

      {sumCheck.isMismatched && (
        <div className="flex flex-col gap-1 rounded-2xl bg-caution-soft px-4 py-3 text-sm text-caution" role="alert">
          <p className="font-semibold">Amounts don&apos;t add up.</p>
          <p className="tabular-nums">
            Line items + tax + tip = {formatCents(sumCheck.computedSumCents)}
            {sumCheck.differenceCents !== null ? (
              <>
                {" "}
                vs. a total of {receipt.totalCents !== null ? formatCents(receipt.totalCents) : "—"} (off by{" "}
                {formatCents(sumCheck.differenceCents)}).
              </>
            ) : (
              <> (no total extracted).</>
            )}
          </p>
        </div>
      )}

      <section className="flex flex-col gap-2 card p-5">
        <h2 className="font-display text-lg font-extrabold text-ink">Reconciliation</h2>
        {receipt.transaction ? (
          <p className="text-sm tabular-nums text-ink-soft">
            Linked to the {formatDate(receipt.transaction.postedDate)} transaction &ldquo;
            {receipt.transaction.merchant ?? receipt.transaction.normalizedDesc}&rdquo; for{" "}
            {formatCents(receipt.transaction.amountCents)}.
          </p>
        ) : receipt.status === "unmatched" ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-ink-soft">
              No match found. Select a charge below, or use the{" "}
              <Link href="/review" className="text-accent underline">
                Review Queue
              </Link>
              .
            </p>
            <PossibleTransactions receipt={receipt} />
          </div>
        ) : (
          <p className="text-sm text-ink-soft">Not reconciled yet.</p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-display text-lg font-extrabold text-ink">Line Items by Budget Line</h2>
        {groups.length === 0 ? (
          <p className="text-sm text-ink-soft">No line items.</p>
        ) : (
          groups.map((group) => (
            <div
              key={group.label}
              className="flex flex-col divide-y divide-line card"
            >
              <div className="flex items-center justify-between px-4 py-2 text-sm font-semibold text-ink">
                <span>{group.label}</span>
                <span className="tabular-nums">{formatCents(group.subtotalCents)}</span>
              </div>
              {group.items.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                  <div className="flex flex-col">
                    <span className="text-ink">
                      {item.name}
                      {item.quantity !== 1 ? ` × ${item.quantity}` : ""}
                    </span>
                    <span className="text-xs text-ink-soft">
                      {categoryLabel(item)} · Confidence: {confidenceLabel(item.confidence)}
                    </span>
                  </div>
                  <span className="tabular-nums text-ink-soft">{formatCents(item.lineTotalCents)}</span>
                </div>
              ))}
            </div>
          ))
        )}
      </section>

      {/* Not offered while the receipt is still being read: deleting it then would race the pipeline. */}
      {receiptProcessingState(receipt) !== "processing" && (
        <DeleteReceiptButton
          receiptId={receipt.id}
          lineItemCount={receipt.lineItems.length}
          linkedToTransaction={receipt.transaction !== null}
        />
      )}
    </div>
  );
}
