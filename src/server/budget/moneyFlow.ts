/**
 * Money in and out for one budget month, by day — the data behind the
 * dashboard's "Money in & out" chart (docs/DESIGN.md §10.8).
 *
 * It is about real money moving, so it starts from the transactions, and it
 * follows the same rules as the rest of the app so its numbers agree with them:
 *
 *   OUT  — what a posted debit actually cost: its charge net of any recoup
 *          (`spendCents`, §10.2). A credit that has been filed under a budget
 *          line (a refund, a reversed fee) comes off OUT rather than counting as
 *          money in, exactly as it comes off that line's spending.
 *   IN   — every other credit: paychecks, interest, a Zelle from a friend.
 *   LEFT OUT — transfers between the household's own accounts (savings to
 *          checking, a card payment): money moving isn't money earned or spent,
 *          so counting either leg would inflate both lines. Also left out:
 *          transactions excluded from the budget (a wedding, a move), because
 *          this sits beside budget numbers and should match them.
 *   PENDING — not counted until it posts (its date and amount can still change).
 *
 * Pay the app can't see (it landed in an account that isn't connected) is on the
 * income calendar as a received paycheck with no transaction behind it. Those
 * count as money IN on the day received, so the chart doesn't miss them. A
 * received paycheck that DOES have a matching deposit (same day, same amount) is
 * not added again: the deposit already counted it.
 *
 * Dates: stored UTC-midnight, so `getUTCDate()` is the day (the import convention).
 */
import { prisma } from "@/server/db";
import { getMonthDateRange } from "@/server/import/dateUtils";
import { spendCents } from "./chargedCents";
import { TRANSFER_PROVENANCE } from "@/server/categorization/transfers";
import { PLACEHOLDER_PROVENANCE } from "./placeholders";
import type { MoneyFlowDay } from "./moneyFlowSeries";

export interface MoneyFlow {
  year: number;
  month: number;
  /** One entry per day of the month, 1..N, including quiet days. */
  days: MoneyFlowDay[];
  totalInCents: number;
  totalOutCents: number;
  /** How much of totalInCents is recorded paychecks with no bank transaction behind them. */
  manualInCents: number;
  /**
   * Estimated spending ("Accounts Merge Nov" placeholders) in the budget but NOT in this chart,
   * which shows real money moving. Reported so the card can say so.
   */
  estimatedOutCents: number;
}

export async function getMoneyFlow(budgetMonthId: string): Promise<MoneyFlow> {
  const budgetMonth = await prisma.budgetMonth.findUniqueOrThrow({
    where: { id: budgetMonthId },
    include: { incomes: true },
  });
  const { year, month } = budgetMonth;
  const { start, end } = getMonthDateRange(year, month);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const transactions = await prisma.transaction.findMany({
    where: {
      status: "posted",
      excludedFromBudget: false,
      postedDate: { gte: start, lt: end },
      // Neither a transfer nor a placeholder estimate. "Not one of these" has to allow
      // NULL explicitly: SQL's `<> 'x'` is false for a NULL.
      OR: [{ categorizedBy: null }, { categorizedBy: { notIn: [TRANSFER_PROVENANCE, PLACEHOLDER_PROVENANCE] } }],
    },
    select: { postedDate: true, amountCents: true, recoupCents: true, budgetLineId: true },
  });

  const estimated = await prisma.transaction.aggregate({
    where: { categorizedBy: PLACEHOLDER_PROVENANCE, status: "posted", postedDate: { gte: start, lt: end } },
    _sum: { amountCents: true },
  });

  const days: MoneyFlowDay[] = Array.from({ length: daysInMonth }, (_, i) => ({ day: i + 1, inCents: 0, outCents: 0 }));
  const dayOf = (date: Date) => days[date.getUTCDate() - 1];

  // Deposits that already count, keyed so a received paycheck can be matched to one.
  const depositKeys = new Set<string>();
  for (const t of transactions) {
    const day = dayOf(t.postedDate);
    if (t.amountCents > 0 && t.budgetLineId === null) {
      day.inCents += t.amountCents;
      depositKeys.add(`${t.postedDate.toISOString().slice(0, 10)}|${t.amountCents}`);
    } else {
      // A debit, or a credit filed under a budget line (a refund): both net against OUT.
      day.outCents += spendCents(t);
    }
  }

  // Paychecks recorded as received with no matching deposit: money the bank data can't see.
  let manualInCents = 0;
  for (const income of budgetMonth.incomes) {
    if (income.actualCents === null || income.receivedDate === null) continue;
    if (income.receivedDate < start || income.receivedDate >= end) continue;
    const key = `${income.receivedDate.toISOString().slice(0, 10)}|${income.actualCents}`;
    if (depositKeys.has(key)) continue; // already counted as a deposit
    dayOf(income.receivedDate).inCents += income.actualCents;
    manualInCents += income.actualCents;
  }

  return {
    year,
    month,
    days,
    totalInCents: days.reduce((sum, d) => sum + d.inCents, 0),
    totalOutCents: days.reduce((sum, d) => sum + d.outCents, 0),
    manualInCents,
    estimatedOutCents: Math.abs(estimated._sum.amountCents ?? 0),
  };
}
