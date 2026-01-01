"use client";

import { Ban, Clock, Receipt, SearchX, StickyNote } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { categoryClassesFor } from "@/server/budget/categoryColors";
import { formatMoneyCents } from "@/server/budget/moneyFlowSeries";
import type { CategoryGroupNode } from "@/server/categorization/groupedCategoryOptions";
import { dayHeading, groupByDay, type TransactionRow } from "@/server/transactions/rows";
import { loadMoreTransactionsAction } from "./actions";
import { TransactionSheet } from "./TransactionSheet";

const chip = "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold";

function CategoryChip({ row }: { row: TransactionRow }) {
  if (row.kind === "transfer") return <span className={`${chip} bg-surface-2 text-ink-soft`}>Transfer</span>;
  if (row.kind === "income") return <span className={`${chip} bg-good-soft text-good`}>Income</span>;
  if (row.splitItemCount !== null) {
    return (
      <span className={`${chip} bg-surface-2 text-ink-soft`}>
        Split · {row.splitItemCount} item{row.splitItemCount === 1 ? "" : "s"}
      </span>
    );
  }
  if (row.categoryLabel && row.categoryGroup) {
    const colors = categoryClassesFor(row.categoryGroup);
    return (
      <span className={`${chip} ${colors.band} ${colors.text}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${colors.dot}`} />
        {row.categoryLabel}
      </span>
    );
  }
  return <span className={`${chip} bg-caution-soft text-caution`}>Uncategorized</span>;
}

/** Money in (a deposit or a refund) reads green with a plus; everything else is the plain amount. */
function Amount({ row }: { row: TransactionRow }) {
  const incoming = row.amountCents > 0 && row.kind !== "transfer";
  const text = formatMoneyCents(Math.abs(row.amountCents));
  return (
    <span
      className={`font-display text-base font-extrabold tabular-nums ${
        row.kind === "transfer" ? "text-ink-soft" : incoming ? "text-good-dark" : "text-ink"
      } ${row.status === "pending" ? "opacity-70" : ""}`}
    >
      {incoming ? `+${text}` : text}
    </span>
  );
}

function RowButton({ row, onOpen }: { row: TransactionRow; onOpen: (id: string) => void }) {
  const needsReview = !row.reviewed && !row.excluded && row.kind === "spending";
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(row.id)}
        className={`flex min-h-14 w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 motion-reduce:transition-none ${
          row.excluded ? "opacity-60" : ""
        }`}
      >
        <span className="flex min-w-0 flex-col gap-1.5">
          <span className="truncate text-sm font-bold text-ink">{row.title}</span>
          <span className="flex flex-wrap items-center gap-1.5">
            <CategoryChip row={row} />
            {needsReview && <span className={`${chip} bg-accent-soft text-accent`}>To review</span>}
            {row.status === "pending" && (
              <span className={`${chip} bg-surface-2 text-ink-soft`}>
                <Clock size={11} strokeWidth={2.5} />
                Pending
              </span>
            )}
            {row.excluded && (
              <span className={`${chip} bg-surface-2 text-ink-soft`}>
                <Ban size={11} strokeWidth={2.5} />
                Out of budget
              </span>
            )}
            {row.receiptId && <Receipt size={13} strokeWidth={2} className="text-ink-soft" aria-label="Has receipt" />}
            {row.note && <StickyNote size={13} strokeWidth={2} className="text-ink-soft" aria-label="Has note" />}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <Amount row={row} />
          <span className="max-w-32 truncate text-xs text-ink-soft sm:max-w-60">{row.accountName}</span>
        </span>
      </button>
    </li>
  );
}

export function TransactionList({
  initialRows,
  initialCursor,
  query,
  today,
  groups,
  filtersActive,
}: {
  initialRows: TransactionRow[];
  initialCursor: string | null;
  /** The page's query string; the next pages are loaded for these same filters. */
  query: string;
  /** "YYYY-MM-DD" in America/Chicago, for "Today" and "Yesterday". */
  today: string;
  groups: CategoryGroupNode[];
  filtersActive: boolean;
}) {
  const [rows, setRows] = useState(initialRows);
  const [cursor, setCursor] = useState(initialCursor);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);

  const loadMore = useCallback(async () => {
    if (!cursor || inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    setLoadError(false);
    try {
      const page = await loadMoreTransactionsAction(query, cursor);
      setRows((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        return [...prev, ...page.rows.filter((r) => !seen.has(r.id))];
      });
      setCursor(page.nextCursor);
    } catch {
      setLoadError(true);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [cursor, query]);

  // Load the next page as the end of the list scrolls into view.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !cursor || loadError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { rootMargin: "400px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [cursor, loadError, loadMore]);

  const open = rows.find((r) => r.id === openId) ?? null;

  if (rows.length === 0) {
    return (
      <div className="card flex flex-col items-center justify-center gap-3 py-14 text-center">
        <div className="rounded-full bg-surface-2 p-3">
          <SearchX size={22} strokeWidth={2} className="text-ink-soft" />
        </div>
        <p className="font-semibold text-ink">No transactions found</p>
        {filtersActive && (
          <Link href="/transactions" className="btn btn-secondary btn-sm">
            Reset filters
          </Link>
        )}
      </div>
    );
  }

  const days = groupByDay(rows);

  return (
    <>
      <div className="flex flex-col gap-4">
        {days.map((day) => (
          <section key={day.day} aria-label={dayHeading(day.day, today)} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between px-1">
              <h2 className="text-xs font-bold uppercase tracking-wide text-ink-soft">{dayHeading(day.day, today)}</h2>
              {day.spentCents !== 0 && (
                <span className="text-xs font-semibold tabular-nums text-ink-soft">
                  {day.spentCents < 0 ? "+" : ""}
                  {formatMoneyCents(Math.abs(day.spentCents))}
                </span>
              )}
            </div>
            <ul className="card flex flex-col divide-y divide-line overflow-hidden">
              {day.rows.map((row) => (
                <RowButton key={row.id} row={row} onOpen={setOpenId} />
              ))}
            </ul>
          </section>
        ))}
      </div>

      <div ref={sentinel} className="flex flex-col items-center gap-2 py-4">
        {loading && <span className="text-sm text-ink-soft">Loading</span>}
        {loadError && (
          <button type="button" onClick={() => void loadMore()} className="btn btn-secondary btn-sm">
            Try again
          </button>
        )}
        {cursor && !loading && !loadError && (
          <button type="button" onClick={() => void loadMore()} className="btn btn-secondary btn-sm">
            Show more
          </button>
        )}
        {!cursor && <span className="text-xs text-ink-soft">{rows.length} shown</span>}
      </div>

      {open && (
        <TransactionSheet
          key={open.id}
          row={open}
          groups={groups}
          onClose={() => setOpenId(null)}
          onUpdated={(updated) => setRows((prev) => prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)))}
        />
      )}
    </>
  );
}
