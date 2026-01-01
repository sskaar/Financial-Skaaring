/**
 * The most recent BudgetMonth (docs/DESIGN.md §10.1). Every month owns its own
 * full copy of the group/line tree, so any query that lists BudgetLines for a
 * *choice* (the Review category picker, the AI's valid-choice list) must be
 * scoped to one month or each line appears once per month.
 *
 * Latest-by-(year, month), not by createdAt: a roll-forward can be created out
 * of order, and "latest" here means the calendar's latest.
 */
import { prisma } from "@/server/db";

export async function latestBudgetMonthId(): Promise<string | null> {
  const month = await prisma.budgetMonth.findFirst({
    orderBy: [{ year: "desc" }, { month: "desc" }],
    select: { id: true },
  });
  return month?.id ?? null;
}
