/**
 * Re-derives every Fund's carried balance from the spending history.
 *
 * A Fund's `sinkingBalanceCents` is written once, when its month is rolled
 * forward (§10.6): `newBalance = oldBalance + plannedCents - spentCents`. That
 * stored value is only as right as the spending counted AT THAT MOMENT. It goes
 * stale whenever the history under it changes — a charge categorized later, or,
 * as happened here, the spending math itself being corrected so that charges
 * pointing at another month's copy of a line finally counted in their own month.
 *
 * This replays the rule from the earliest month of each fund, in order, using
 * today's `computeLineSpending`, and rewrites any month whose stored balance
 * disagrees. The earliest month's stored balance is kept as the starting point
 * (it is the opening balance; there is nothing before it to derive it from).
 *
 * A fund is identified across months the way everything else is (logicalLine.ts):
 * group name + line name. The Savings Pool is left alone: its balance also moves
 * by manual allocations (`allocateFromPool`), which can't be re-derived from spending.
 * Idempotent — a second run changes nothing.
 */
import { prisma } from "@/server/db";
import { computeLineSpending } from "./computeLineSpending";

export interface FundBalanceChange {
  fundName: string;
  year: number;
  month: number;
  fromCents: number;
  toCents: number;
}

export async function recomputeFundBalances(): Promise<FundBalanceChange[]> {
  const fundLines = await prisma.budgetLine.findMany({
    where: { isSinkingFund: true, isSavingsPool: false },
    include: { group: { include: { budgetMonth: true } } },
  });

  const byFund = new Map<string, typeof fundLines>();
  for (const line of fundLines) {
    const key = `${line.group.name}::${line.name}`;
    byFund.set(key, [...(byFund.get(key) ?? []), line]);
  }

  const changes: FundBalanceChange[] = [];
  for (const lines of byFund.values()) {
    lines.sort(
      (a, b) =>
        a.group.budgetMonth.year * 12 + a.group.budgetMonth.month -
        (b.group.budgetMonth.year * 12 + b.group.budgetMonth.month),
    );

    let carried = lines[0].sinkingBalanceCents; // the opening balance: kept as is
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (i > 0 && line.sinkingBalanceCents !== carried) {
        await prisma.budgetLine.update({ where: { id: line.id }, data: { sinkingBalanceCents: carried } });
        changes.push({
          fundName: line.name,
          year: line.group.budgetMonth.year,
          month: line.group.budgetMonth.month,
          fromCents: line.sinkingBalanceCents,
          toCents: carried,
        });
      }
      // This month's leftover opens the next month.
      const { spentCents } = await computeLineSpending(line.id);
      carried = carried + line.plannedCents - spentCents;
    }
  }
  return changes;
}
