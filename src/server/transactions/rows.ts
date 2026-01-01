/**
 * What a Transactions row is and how a set of them adds up (docs/DESIGN.md §10.12). Pure: no
 * database, no React, so Client Components can import it and the tests need no fixtures.
 */
import { spendCents } from "@/server/budget/chargedCents";

export type TransactionKind = "spending" | "income" | "transfer";

/**
 * Derived, never stored. `deposit` and `transfer` are recorded as the row's `categorizedBy`
 * provenance (§9); anything else is spending, including a refund (a positive amount that is not a
 * deposit still reduces spending, §10.2).
 */
export function transactionKind(categorizedBy: string | null): TransactionKind {
  if (categorizedBy === "deposit") return "income";
  if (categorizedBy === "transfer") return "transfer";
  return "spending";
}

/** One transaction as the screen shows it: plain, serializable values only. */
export interface TransactionRow {
  id: string;
  /** "YYYY-MM-DD", the bank's posted day. */
  day: string;
  title: string;
  rawDescription: string;
  amountCents: number;
  status: "pending" | "posted";
  accountName: string;
  kind: TransactionKind;
  /** Budget group name for the color, or null when there is no single category. */
  categoryGroup: string | null;
  /** "Groceries" or "Groceries · Produce"; null when uncategorized or split. */
  categoryLabel: string | null;
  /** Number of receipt line items when a reconciled receipt splits this charge. */
  splitItemCount: number | null;
  reviewed: boolean;
  excluded: boolean;
  recoupCents: number;
  /** "YYYY-MM" when this counts toward a month other than the one it posted in. */
  countsTowardMonth: string | null;
  receiptId: string | null;
  note: string;
}

/** What a row adds to Spent: its §10.2 spend, for spending that is not kept out of the budget. */
export function rowSpendCents(row: Pick<TransactionRow, "kind" | "excluded" | "amountCents" | "recoupCents">): number {
  if (row.kind !== "spending" || row.excluded) return 0;
  return spendCents(row);
}

export interface TransactionSummary {
  count: number;
  /** Net spending: charges minus recoups, refunds subtracting. */
  spentCents: number;
  /** Deposits. */
  incomeCents: number;
}

export function summarize(
  rows: ReadonlyArray<Pick<TransactionRow, "kind" | "excluded" | "amountCents" | "recoupCents">>,
): TransactionSummary {
  let spentCents = 0;
  let incomeCents = 0;
  for (const row of rows) {
    spentCents += rowSpendCents(row);
    if (row.kind === "income") incomeCents += row.amountCents;
  }
  return { count: rows.length, spentCents, incomeCents };
}

export interface DayGroup {
  day: string;
  rows: TransactionRow[];
  /** What the day's rows add to Spent. */
  spentCents: number;
}

/** Groups rows (already newest first) into consecutive days. */
export function groupByDay(rows: ReadonlyArray<TransactionRow>): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.day === row.day) {
      last.rows.push(row);
      last.spentCents += rowSpendCents(row);
    } else {
      groups.push({ day: row.day, rows: [row], spentCents: rowSpendCents(row) });
    }
  }
  return groups;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Today", "Yesterday", "Tue, Dec 2", or "Tue, Dec 2, 2025" for another year. `day` and `today` are "YYYY-MM-DD". */
export function dayHeading(day: string, today: string): string {
  if (day === today) return "Today";
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const [ty, tm, td] = today.split("-").map(Number);
  const yesterday = new Date(Date.UTC(ty, tm - 1, td - 1)).toISOString().slice(0, 10);
  if (day === yesterday) return "Yesterday";
  const base = `${WEEKDAYS[date.getUTCDay()]}, ${MONTHS[m - 1]} ${d}`;
  return y === ty ? base : `${base}, ${y}`;
}
