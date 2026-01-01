/**
 * Dashboard read queries (docs/DESIGN.md §10.5 / this phase's task item 7).
 * Pure Prisma reads composed with computeLineSpending (§10.2) — kept out of
 * src/app/page.tsx itself, matching this codebase's established convention
 * (e.g. src/server/categorization/reviewQueue.ts feeding src/app/review/page.tsx)
 * of thin route components backed by a queries module.
 */
import { prisma } from "@/server/db";
import { computeLineSpending } from "./computeLineSpending";
import { nextCalendarMonth } from "@/server/import/dateUtils";

/** The most recent BudgetMonth by (year, month) — "current" for the dashboard. */
export async function getLatestBudgetMonth() {
  return prisma.budgetMonth.findFirst({
    orderBy: [{ year: "desc" }, { month: "desc" }],
  });
}

export interface LineWithSpending {
  id: string;
  name: string;
  plannedCents: number;
  isSinkingFund: boolean;
  isSavingsPool: boolean;
  sinkingBalanceCents: number;
  sortOrder: number;
  spentCents: number;
  remainingCents: number;
}

export interface GroupWithSpending {
  id: string;
  name: string;
  lines: LineWithSpending[];
}

/** Every group/line for a BudgetMonth, each line annotated with computeLineSpending's result. */
export async function getGroupsWithSpending(budgetMonthId: string): Promise<GroupWithSpending[]> {
  const groups = await prisma.budgetGroup.findMany({
    where: { budgetMonthId },
    orderBy: { sortOrder: "asc" },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });

  const result: GroupWithSpending[] = [];
  for (const group of groups) {
    const lines: LineWithSpending[] = [];
    for (const line of group.lines) {
      const { spentCents, remainingCents } = await computeLineSpending(line.id);
      lines.push({
        id: line.id,
        name: line.name,
        plannedCents: line.plannedCents,
        isSinkingFund: line.isSinkingFund,
        isSavingsPool: line.isSavingsPool,
        sinkingBalanceCents: line.sinkingBalanceCents,
        sortOrder: line.sortOrder,
        spentCents,
        remainingCents,
      });
    }
    result.push({ id: group.id, name: group.name, lines });
  }
  return result;
}

/** Whether a BudgetMonth already exists for the calendar month right after (year, month). */
export async function nextMonthAlreadyExists(year: number, month: number): Promise<boolean> {
  const next = nextCalendarMonth(year, month);
  const existing = await prisma.budgetMonth.findUnique({
    where: { year_month: { year: next.year, month: next.month } },
  });
  return existing !== null;
}
