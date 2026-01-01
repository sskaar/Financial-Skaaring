/**
 * Read-only reporting for transactions the household has excluded from the
 * budget (`Transaction.excludedFromBudget`, docs/DESIGN.md §10.2).
 *
 * WHY THIS EXISTS: excluding a one-off (a honeymoon, a move) makes 50+
 * transactions vanish from every bucket and from the Review Queue at once.
 * Without somewhere that says so, the money is simply gone from the app's
 * view with no explanation — and months later "why is Restaurants only $211
 * when we clearly spent more" has no answer anywhere in the UI. This surfaces
 * the count and totals so the exclusion stays visible and auditable.
 *
 * Deliberately read-only: un-excluding is rare and deliberate, so it does not
 * get a one-tap control that could be hit by accident.
 */
import { prisma } from "@/server/db";

export interface ExcludedTransactionsSummary {
  count: number;
  /** Net signed cents across all excluded rows (negative = money out). */
  netCents: number;
  /** Signed cents for the excluded rows that DID have a budget line, i.e. the amount actually removed from buckets. */
  bucketedNetCents: number;
  earliestDate: Date | null;
  latestDate: Date | null;
}

export async function getExcludedTransactionsSummary(): Promise<ExcludedTransactionsSummary> {
  const excluded = await prisma.transaction.findMany({
    where: { excludedFromBudget: true },
    select: { amountCents: true, postedDate: true, budgetLineId: true },
    orderBy: { postedDate: "asc" },
  });

  if (excluded.length === 0) {
    return { count: 0, netCents: 0, bucketedNetCents: 0, earliestDate: null, latestDate: null };
  }

  let netCents = 0;
  let bucketedNetCents = 0;
  for (const transaction of excluded) {
    netCents += transaction.amountCents;
    // An excluded row with no budget line never contributed to a bucket in
    // the first place, so it is reported separately — otherwise the headline
    // number wouldn't reconcile against what the buckets actually changed by.
    if (transaction.budgetLineId) bucketedNetCents += transaction.amountCents;
  }

  return {
    count: excluded.length,
    netCents,
    bucketedNetCents,
    earliestDate: excluded[0]!.postedDate,
    latestDate: excluded[excluded.length - 1]!.postedDate,
  };
}
