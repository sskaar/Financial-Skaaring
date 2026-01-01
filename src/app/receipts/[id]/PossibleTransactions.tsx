/**
 * "Possible transactions" for an unmatched receipt, shown under Reconciliation
 * on the receipt's own page: the bank charges it could be, found by the store it
 * is from (Grocer) or by its dollar amount, each with a one-tap Link. Ranking and
 * eligibility live in listCandidateTransactionsForManualLink (reviewQueue.ts),
 * shared with the Review page's picker so the two never disagree.
 *
 * Only likely candidates are listed here (same store and/or same amount); the
 * Review page's picker still offers every charge for the odd case where the
 * match is neither.
 */
import {
  listCandidateTransactionsForManualLink,
  type ManualLinkRelevance,
} from "@/server/categorization/reviewQueue";
import { linkReceiptToTransactionAction } from "../../review/actions";

function formatCents(cents: number): string {
  return (Math.abs(cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

// Posted dates are UTC midnight (the import convention), so format in UTC or they shift a day.
function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

const GROUPS: { relevance: Exclude<ManualLinkRelevance, "other">; heading: string; limit: number }[] = [
  { relevance: "best", heading: "Same store and amount", limit: 5 },
  { relevance: "amount", heading: "Same amount", limit: 5 },
  { relevance: "store", heading: "Same store", limit: 8 },
];

export async function PossibleTransactions({
  receipt,
}: {
  receipt: { id: string; merchant: string | null; totalCents: number | null; purchaseDate: Date | null };
}) {
  const candidates = await listCandidateTransactionsForManualLink(receipt);
  const groups = GROUPS.map((group) => ({
    ...group,
    transactions: candidates.filter((t) => t.relevance === group.relevance).slice(0, group.limit),
  })).filter((group) => group.transactions.length > 0);

  if (groups.length === 0) {
    return (
      <p className="text-sm text-ink-soft">
        No matching charges.
      </p>
    );
  }


  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <div key={group.relevance} className="flex flex-col gap-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-soft">{group.heading}</h3>
          <ul className="flex flex-col divide-y divide-line rounded-2xl border border-line">
            {group.transactions.map((transaction) => (
              <li key={transaction.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate font-medium text-ink">
                    {transaction.merchant ?? transaction.normalizedDesc}
                  </span>
                  <span className="truncate text-xs text-ink-soft">
                    {formatDate(transaction.postedDate)} · {transaction.account.name}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="tabular-nums text-ink">{formatCents(transaction.amountCents)}</span>
                  <form action={linkReceiptToTransactionAction}>
                    <input type="hidden" name="receiptId" value={receipt.id} />
                    <input type="hidden" name="transactionId" value={transaction.id} />
                    <button type="submit" className="btn btn-secondary btn-sm">
                      Link
                    </button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
