// Transactions (docs/DESIGN.md §10.12): the ledger of every real transaction, searchable and
// filterable. The filters live in the URL, so this page is server-rendered for whatever view the
// URL describes and the filter controls just navigate.
import { ListChecks } from "lucide-react";
import Link from "next/link";
import { AppNav } from "../AppNav";
import { formatMoneyCents } from "@/server/budget/moneyFlowSeries";
import { listCategoryPickerOptions } from "@/server/categorization/reviewQueue";
import { buildCategoryGroups } from "@/server/categorization/groupedCategoryOptions";
import { activeFilterCount, DEFAULT_RANGE, filtersToQuery, parseFilters } from "@/server/transactions/filters";
import {
  countNeedingReview,
  listFilterOptions,
  listTransactions,
  summarizeTransactions,
} from "@/server/transactions/list";
import { chicagoDayString } from "@/server/wealth/snapshots";
import { FilterBar } from "./FilterBar";
import { TransactionList } from "./TransactionList";

// Reads live data, so never prerender at build time.
export const dynamic = "force-dynamic";

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseFilters(await searchParams);
  const query = filtersToQuery(filters);

  const [page, summary, options, categoryOptions, reviewCount] = await Promise.all([
    listTransactions(filters),
    summarizeTransactions(filters),
    listFilterOptions(),
    listCategoryPickerOptions(),
    countNeedingReview(),
  ]);

  const filtersActive = activeFilterCount(filters) > 0 || filters.q !== "" || filters.range !== DEFAULT_RANGE;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 bg-surface px-4 pt-6 pb-28 lg:max-w-3xl">
      <AppNav active="transactions" />
      <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">Transactions</h1>

      {reviewCount > 0 && (
        <Link
          href="/review"
          className="card flex items-center justify-between gap-3 border-2 border-accent px-4 py-3 transition-transform active:scale-[0.99] motion-reduce:transition-none"
        >
          <span className="flex items-center gap-2 font-display text-base font-extrabold text-ink">
            <ListChecks size={18} strokeWidth={2.5} className="text-accent" />
            {reviewCount} to review
          </span>
          <span className="text-sm font-bold text-accent">Review</span>
        </Link>
      )}

      <FilterBar filters={filters} options={options} />

      <dl className="card grid grid-cols-3 gap-3 px-4 py-3" aria-label="Totals for the filtered transactions">
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-xs font-semibold text-ink-soft">Spent</dt>
          <dd className="truncate font-display text-lg font-extrabold tabular-nums text-ink">
            {formatMoneyCents(summary.spentCents)}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-xs font-semibold text-ink-soft">Income</dt>
          <dd className="truncate font-display text-lg font-extrabold tabular-nums text-good-dark">
            {formatMoneyCents(summary.incomeCents)}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-xs font-semibold text-ink-soft">Transactions</dt>
          <dd className="font-display text-lg font-extrabold tabular-nums text-ink">{summary.count.toLocaleString("en-US")}</dd>
        </div>
      </dl>

      {/* Keyed by the filters so changing them starts a fresh list instead of appending to the old one. */}
      <TransactionList
        key={query}
        initialRows={page.rows}
        initialCursor={page.nextCursor}
        query={query}
        today={chicagoDayString()}
        groups={buildCategoryGroups(categoryOptions)}
        filtersActive={filtersActive}
      />
    </div>
  );
}
