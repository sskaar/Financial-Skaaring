/**
 * Loads the budget months Trends needs (docs/DESIGN.md §10.14): each month's lines with their
 * §10.2 spend, minus Funds and the Savings Pool. The math lives in trends.ts.
 */
import { prisma } from "@/server/db";
import { currentYearMonthInChicago } from "@/server/import/dateUtils";
import { getGroupsWithSpending } from "./dashboardQueries";
import { addMonths, type TrendMonth, type YearMonth } from "./trends";

/** Months before the window that the Movers average can reach back to. */
const EXTRA_MONTHS_BEFORE_WINDOW = 3;

export interface TrendData {
  /** The current calendar month in America/Chicago: the window's last month, still in progress. */
  current: YearMonth;
  months: TrendMonth[];
}

export async function loadTrendData(windowMonths: number, now: Date = new Date()): Promise<TrendData> {
  const current = currentYearMonthInChicago(now);
  const first = addMonths(current, -(windowMonths - 1 + EXTRA_MONTHS_BEFORE_WINDOW));
  const stored = await prisma.budgetMonth.findMany({
    where: {
      OR: [{ year: { gt: first.year } }, { year: first.year, month: { gte: first.month } }],
    },
    orderBy: [{ year: "asc" }, { month: "asc" }],
    select: { id: true, year: true, month: true },
  });

  const months: TrendMonth[] = [];
  for (const m of stored) {
    if (m.year * 12 + m.month > current.year * 12 + current.month) continue;
    const groups = await getGroupsWithSpending(m.id);
    months.push({
      year: m.year,
      month: m.month,
      lines: groups.flatMap((g) =>
        g.lines
          .filter((l) => !l.isSinkingFund && !l.isSavingsPool)
          .map((l) => ({ group: g.name, line: l.name, plannedCents: l.plannedCents, spentCents: l.spentCents })),
      ),
    });
  }
  return { current, months };
}
