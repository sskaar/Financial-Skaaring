import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as IncomeModule from "@/server/budget/income";
import type { rollForwardMonth as RollForwardFn } from "@/server/budget/rollForwardMonth";

/**
 * "Extra" income is pay that wasn't in the plan (a bonus, a third paycheck in a
 * three-Friday month), added by hand from the home page calendar. It must not
 * leak into next month's plan, and a planned paycheck must never be removable
 * by the same route.
 */

let prisma: PrismaClient;
let income: typeof IncomeModule;
let rollForwardMonth: typeof RollForwardFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  income = await import("@/server/budget/income");
  ({ rollForwardMonth } = await import("@/server/budget/rollForwardMonth"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// A synthetic-year range no other file uses, and below adapter.test.ts's (it treats
// the highest year as the "latest" month).
let yearSeq = 19000;

async function makeMonth(month = 6) {
  yearSeq += 1;
  const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month, status: "draft" } });
  return { budgetMonth, year: yearSeq };
}

const day = (year: number, month: number, d: number) => new Date(Date.UTC(year, month - 1, d));

describe("addExtraIncome", () => {
  it("creates an extra row received that day, with expected = actual", async () => {
    const { budgetMonth, year } = await makeMonth(6);

    const row = await income.addExtraIncome({
      budgetMonthId: budgetMonth.id,
      source: "  Bonus  ",
      actualCents: 150000,
      receivedDate: day(year, 6, 12),
    });

    expect(row.isExtra).toBe(true);
    expect(row.source).toBe("Bonus"); // trimmed
    expect(row.actualCents).toBe(150000);
    expect(row.expectedCents).toBe(150000);
    expect(row.receivedDate?.getTime()).toBe(day(year, 6, 12).getTime());
  });

  it("refuses a date outside the budget month (it would file the pay in the wrong month)", async () => {
    const { budgetMonth, year } = await makeMonth(6);
    const base = { budgetMonthId: budgetMonth.id, source: "Bonus", actualCents: 1000 };

    await expect(income.addExtraIncome({ ...base, receivedDate: day(year, 7, 1) })).rejects.toThrow(/outside this budget month/);
    await expect(income.addExtraIncome({ ...base, receivedDate: day(year, 5, 31) })).rejects.toThrow(/outside this budget month/);
    await expect(income.addExtraIncome({ ...base, receivedDate: day(year - 1, 6, 12) })).rejects.toThrow(/outside this budget month/);
    expect(await prisma.income.count({ where: { budgetMonthId: budgetMonth.id } })).toBe(0);
  });

  it("rejects a blank name, a non-positive or fractional amount, and an invalid date", async () => {
    const { budgetMonth, year } = await makeMonth(6);
    const ok = { budgetMonthId: budgetMonth.id, source: "Bonus", actualCents: 1000, receivedDate: day(year, 6, 1) };

    await expect(income.addExtraIncome({ ...ok, source: "   " })).rejects.toThrow();
    await expect(income.addExtraIncome({ ...ok, actualCents: 0 })).rejects.toThrow();
    await expect(income.addExtraIncome({ ...ok, actualCents: -100 })).rejects.toThrow();
    await expect(income.addExtraIncome({ ...ok, actualCents: 10.5 })).rejects.toThrow();
    await expect(income.addExtraIncome({ ...ok, receivedDate: new Date("nope") })).rejects.toThrow();
    expect(await prisma.income.count({ where: { budgetMonthId: budgetMonth.id } })).toBe(0);
  });
});

describe("deleteExtraIncome", () => {
  it("removes an extra row", async () => {
    const { budgetMonth, year } = await makeMonth(6);
    const row = await income.addExtraIncome({ budgetMonthId: budgetMonth.id, source: "Bonus", actualCents: 5000, receivedDate: day(year, 6, 2) });

    expect(await income.deleteExtraIncome(row.id)).toEqual({ ok: true });
    expect(await prisma.income.count({ where: { id: row.id } })).toBe(0);
  });

  it("refuses to remove a planned paycheck, which is part of the budget", async () => {
    const { budgetMonth } = await makeMonth(6);
    const planned = await prisma.income.create({
      data: { budgetMonthId: budgetMonth.id, source: "Paycheck", expectedCents: 200000 },
    });

    const result = await income.deleteExtraIncome(planned.id);

    expect(result.ok).toBe(false);
    expect(await prisma.income.count({ where: { id: planned.id } })).toBe(1);
  });

  it("reports a missing row instead of throwing", async () => {
    expect((await income.deleteExtraIncome("does-not-exist")).ok).toBe(false);
  });
});

describe("rollForwardMonth and extra income", () => {
  it("copies the planned paychecks into the new month but leaves extra income behind", async () => {
    const { budgetMonth, year } = await makeMonth(6);
    await prisma.income.create({
      data: { budgetMonthId: budgetMonth.id, source: "Planned Paycheck", expectedCents: 200000, expectedDate: day(year, 6, 8), actualCents: 202821, receivedDate: day(year, 6, 9) },
    });
    await income.addExtraIncome({ budgetMonthId: budgetMonth.id, source: "One-off Bonus", actualCents: 90000, receivedDate: day(year, 6, 20) });

    const result = await rollForwardMonth(budgetMonth.id);

    const next = await prisma.income.findMany({ where: { budgetMonthId: result.budgetMonthId } });
    expect(next.map((i) => i.source)).toEqual(["Planned Paycheck"]);
    // ...as an unreceived, plan-sized row, exactly as before.
    expect(next[0]).toMatchObject({ expectedCents: 200000, actualCents: null, receivedDate: null, isExtra: false });
    // The source month still has both.
    expect(await prisma.income.count({ where: { budgetMonthId: budgetMonth.id } })).toBe(2);
  });
});
