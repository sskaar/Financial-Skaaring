import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type {
  computeMonthBalance as ComputeMonthBalanceFn,
  confirmMonth as ConfirmMonthFn,
} from "@/server/budget/confirmMonth";

/**
 * docs/DESIGN.md §10.1's confirm pass: "the zero-balance check is advisory in
 * draft, enforced (warned, not blocked) at confirmed ... a month CAN be
 * confirmed even if not perfectly balanced ... Never hard-block confirming."
 */

let prisma: PrismaClient;
let confirmMonth: typeof ConfirmMonthFn;
let computeMonthBalance: typeof ComputeMonthBalanceFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ confirmMonth, computeMonthBalance } = await import("../confirmMonth"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let yearSeq = 60000;

async function makeMonth(opts: {
  plannedCentsList: number[];
  incomeCentsList: number[];
}) {
  yearSeq += 1;
  const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 2, status: "draft" } });
  const group = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Group" } });
  for (const [i, plannedCents] of opts.plannedCentsList.entries()) {
    await prisma.budgetLine.create({
      data: { groupId: group.id, name: `Line ${i}`, plannedCents },
    });
  }
  for (const [i, expectedCents] of opts.incomeCentsList.entries()) {
    await prisma.income.create({
      data: { budgetMonthId: budgetMonth.id, source: `Paycheck ${i}`, expectedCents },
    });
  }
  return budgetMonth;
}

describe("computeMonthBalance / confirmMonth (§10.1)", () => {
  it("a balanced month (income - sum(planned) == 0) reports balanceCents=0", async () => {
    const month = await makeMonth({ plannedCentsList: [50000, 30000, 20000], incomeCentsList: [60000, 40000] });
    const balance = await computeMonthBalance(month.id);
    expect(balance.incomeCents).toBe(100000);
    expect(balance.plannedCents).toBe(100000);
    expect(balance.balanceCents).toBe(0);
  });

  it("confirmMonth sets status='confirmed' and returns a zero balance with no warning needed for a balanced month", async () => {
    const month = await makeMonth({ plannedCentsList: [100000], incomeCentsList: [100000] });
    const result = await confirmMonth(month.id);
    expect(result.status).toBe("confirmed");
    expect(result.balanceCents).toBe(0);

    const persisted = await prisma.budgetMonth.findUniqueOrThrow({ where: { id: month.id } });
    expect(persisted.status).toBe("confirmed");
  });

  it("confirmMonth NEVER blocks on an unbalanced month — it still confirms, reporting a non-zero balance for the UI to warn on", async () => {
    const month = await makeMonth({ plannedCentsList: [70000], incomeCentsList: [100000] });
    const result = await confirmMonth(month.id);

    expect(result.status).toBe("confirmed");
    expect(result.balanceCents).toBe(30000); // unassigned income
    expect(result.incomeCents).toBe(100000);
    expect(result.plannedCents).toBe(70000);

    const persisted = await prisma.budgetMonth.findUniqueOrThrow({ where: { id: month.id } });
    expect(persisted.status).toBe("confirmed");
  });

  it("confirmMonth reports a negative balance (over-assigned) without blocking", async () => {
    const month = await makeMonth({ plannedCentsList: [120000], incomeCentsList: [100000] });
    const result = await confirmMonth(month.id);

    expect(result.status).toBe("confirmed");
    expect(result.balanceCents).toBe(-20000);
  });
});
