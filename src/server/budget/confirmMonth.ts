/**
 * Month confirm pass — docs/DESIGN.md §10.1: "the zero-balance check is
 * advisory in draft, enforced (warned, not blocked) at confirmed — i.e. a
 * month CAN be confirmed even if not perfectly balanced, but the user must
 * see a clear warning when that's the case. Never hard-block confirming."
 *
 * `computeMonthBalance` is shared by two call sites: the dashboard's
 * advisory zero-balance indicator while still `draft`, and `confirmMonth`
 * itself, which returns the same figure so the UI can show the exact same
 * warning banner immediately after confirming an unbalanced month.
 */
import { prisma } from "@/server/db";

export interface MonthBalance {
  incomeCents: number;
  plannedCents: number;
  /** income - sum(planned). Zero means perfectly balanced. */
  balanceCents: number;
}

export async function computeMonthBalance(budgetMonthId: string): Promise<MonthBalance> {
  const month = await prisma.budgetMonth.findUniqueOrThrow({
    where: { id: budgetMonthId },
    include: {
      incomes: true,
      groups: { include: { lines: true } },
    },
  });

  const incomeCents = month.incomes.reduce((sum, income) => sum + income.expectedCents, 0);
  const plannedCents = month.groups.reduce(
    (sum, group) => sum + group.lines.reduce((groupSum, line) => groupSum + line.plannedCents, 0),
    0,
  );

  return { incomeCents, plannedCents, balanceCents: incomeCents - plannedCents };
}

export interface ConfirmMonthResult extends MonthBalance {
  status: "confirmed";
}

/**
 * Marks a BudgetMonth "confirmed" unconditionally — §10.1 explicitly forbids
 * hard-blocking on an unbalanced budget. Returns the balance figure so the
 * caller (Server Action / dashboard) can render a warning when non-zero.
 */
export async function confirmMonth(budgetMonthId: string): Promise<ConfirmMonthResult> {
  const balance = await computeMonthBalance(budgetMonthId);
  await prisma.budgetMonth.update({
    where: { id: budgetMonthId },
    data: { status: "confirmed" },
  });
  return { status: "confirmed", ...balance };
}
