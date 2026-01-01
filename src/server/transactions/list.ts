/**
 * Reads for the Transactions screen (docs/DESIGN.md §10.12): a filtered, paged ledger, its
 * summary, and the options the filter panel offers. Only reads; every figure is derived.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { PLACEHOLDER_ACCOUNT_NAME } from "@/server/budget/placeholders";
import { latestBudgetMonthId } from "@/server/budget/latestMonth";
import { currentDateInChicago } from "@/server/import/dateUtils";
import type { TransactionFilters } from "./filters";
import { buildWhere } from "./where";
import { summarize, transactionKind, type TransactionRow, type TransactionSummary } from "./rows";

export const PAGE_SIZE = 40;

const rowInclude = {
  account: { select: { name: true } },
  itemCategory: { select: { name: true } },
  budgetLine: { select: { name: true, group: { select: { name: true } } } },
  receipt: { select: { id: true, status: true, lineItems: { select: { id: true } } } },
} satisfies Prisma.TransactionInclude;

type RowRecord = Prisma.TransactionGetPayload<{ include: typeof rowInclude }>;

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function toRow(t: RowRecord): TransactionRow {
  const split = t.receipt?.status === "reconciled" ? t.receipt.lineItems.length : null;
  const categoryGroup = split === null ? (t.budgetLine?.group.name ?? null) : null;
  let categoryLabel: string | null = null;
  if (split === null && t.budgetLine) {
    categoryLabel = t.itemCategory ? `${t.budgetLine.name} · ${t.itemCategory.name}` : t.budgetLine.name;
  }
  return {
    id: t.id,
    day: isoDay(t.postedDate),
    title: t.merchant ?? t.normalizedDesc,
    rawDescription: t.rawDescription,
    amountCents: t.amountCents,
    status: t.status === "pending" ? "pending" : "posted",
    accountName: t.account.name,
    kind: transactionKind(t.categorizedBy),
    categoryGroup,
    categoryLabel,
    splitItemCount: split,
    reviewed: t.reviewed,
    excluded: t.excludedFromBudget,
    recoupCents: t.recoupCents,
    countsTowardMonth: t.countsTowardMonth ? monthKey(t.countsTowardMonth) : null,
    receiptId: t.receipt?.id ?? null,
    note: t.note ?? "",
  };
}

/** Keyset cursor over (postedDate desc, id desc): "ISO-day|id". */
function parseCursor(cursor: string | undefined): { postedDate: Date; id: string } | null {
  if (!cursor) return null;
  const [day, id] = cursor.split("|");
  if (!day || !id || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return { postedDate: new Date(`${day}T00:00:00Z`), id };
}

export function todayChicago(now: Date = new Date()) {
  return currentDateInChicago(now);
}

export interface TransactionPage {
  rows: TransactionRow[];
  /** Pass back to get the next page; null when this was the last one. */
  nextCursor: string | null;
}

export async function listTransactions(
  filters: TransactionFilters,
  options: { cursor?: string; limit?: number; now?: Date } = {},
): Promise<TransactionPage> {
  const limit = options.limit ?? PAGE_SIZE;
  const where = buildWhere(filters, todayChicago(options.now));
  const cursor = parseCursor(options.cursor);

  const records = await prisma.transaction.findMany({
    where: cursor
      ? {
          AND: [
            where,
            { OR: [{ postedDate: { lt: cursor.postedDate } }, { postedDate: cursor.postedDate, id: { lt: cursor.id } }] },
          ],
        }
      : where,
    orderBy: [{ postedDate: "desc" }, { id: "desc" }],
    take: limit + 1,
    include: rowInclude,
  });

  const page = records.slice(0, limit);
  const last = page[page.length - 1];
  return {
    rows: page.map(toRow),
    nextCursor: records.length > limit && last ? `${isoDay(last.postedDate)}|${last.id}` : null,
  };
}

/** Count, Spent and Income over the WHOLE filtered set, not just the loaded page. */
export async function summarizeTransactions(filters: TransactionFilters, now: Date = new Date()): Promise<TransactionSummary> {
  const rows = await prisma.transaction.findMany({
    where: buildWhere(filters, todayChicago(now)),
    select: { amountCents: true, recoupCents: true, categorizedBy: true, excludedFromBudget: true },
  });
  return summarize(
    rows.map((r) => ({
      kind: transactionKind(r.categorizedBy),
      excluded: r.excludedFromBudget,
      amountCents: r.amountCents,
      recoupCents: r.recoupCents,
    })),
  );
}

export interface FilterOptions {
  accounts: { id: string; name: string }[];
  groups: { name: string; lines: string[] }[];
}

/** Accounts and the latest month's groups and lines, for the filter panel. */
export async function listFilterOptions(): Promise<FilterOptions> {
  const budgetMonthId = await latestBudgetMonthId();
  const [accounts, groups] = await Promise.all([
    prisma.account.findMany({
      where: { name: { not: PLACEHOLDER_ACCOUNT_NAME } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    budgetMonthId
      ? prisma.budgetGroup.findMany({
          where: { budgetMonthId },
          orderBy: { sortOrder: "asc" },
          select: { name: true, lines: { orderBy: { sortOrder: "asc" }, select: { name: true } } },
        })
      : Promise.resolve([]),
  ]);
  return {
    accounts,
    groups: groups.map((g) => ({ name: g.name, lines: g.lines.map((l) => l.name) })),
  };
}

/** Transactions still waiting for a decision (the Review Queue's size), for the "to review" cards. */
export async function countNeedingReview(): Promise<number> {
  return prisma.transaction.count({
    // Exactly the Review Queue's own filter (reviewQueue.ts listPendingReview), so the two counts agree.
    where: { reviewed: false, excludedFromBudget: false },
  });
}
