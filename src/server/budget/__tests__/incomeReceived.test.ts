import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as IncomeModule from "@/server/budget/income";

/**
 * Pay the app can't see (it landed in a bank that isn't connected) can't be
 * confirmed against a transaction, so it is recorded by hand: what arrived and
 * when. These cover that path and the received-vs-expected summary the home
 * page shows.
 */

let prisma: PrismaClient;
let income: typeof IncomeModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  income = await import("@/server/budget/income");
});

afterAll(async () => {
  await prisma.$disconnect();
});

// A synthetic-year range no other file uses, and below adapter.test.ts's (it treats
// the highest year as the "latest" month).
let yearSeq = 18000;

async function makeIncome(opts: { expectedCents: number; expectedDate?: Date | null }) {
  yearSeq += 1;
  const month = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 11, status: "draft" } });
  const row = await prisma.income.create({
    data: {
      budgetMonthId: month.id,
      source: `Test Paycheck ${yearSeq}`,
      expectedCents: opts.expectedCents,
      expectedDate: opts.expectedDate === undefined ? new Date(Date.UTC(yearSeq, 10, 8)) : opts.expectedDate,
    },
  });
  return { month, row };
}

const read = (id: string) => prisma.income.findUniqueOrThrow({ where: { id } });

describe("recordIncomeReceived", () => {
  it("marks a paycheck received with the amount and date entered — no transaction needed", async () => {
    const { row } = await makeIncome({ expectedCents: 170000 });
    const when = new Date(Date.UTC(2026, 10, 13));

    await income.recordIncomeReceived({ incomeId: row.id, actualCents: 224197, receivedDate: when });

    const after = await read(row.id);
    expect(after.actualCents).toBe(224197);
    expect(after.receivedDate?.getTime()).toBe(when.getTime());
    expect(after.expectedCents).toBe(170000); // the plan is untouched
  });

  it("a received paycheck is no longer offered a bank deposit to match", async () => {
    const { month, row } = await makeIncome({ expectedCents: 123457, expectedDate: new Date(Date.UTC(2026, 10, 8)) });
    const account = await prisma.account.create({ data: { name: `Rcv Account ${yearSeq}` } });
    const batch = await prisma.importBatch.create({
      data: { accountId: account.id, fileName: "x", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
    });
    await prisma.transaction.create({
      data: {
        accountId: account.id,
        importBatchId: batch.id,
        postedDate: new Date(Date.UTC(2026, 10, 9)),
        rawDescription: "PAYROLL",
        normalizedDesc: `PAYROLL ${yearSeq}`,
        amountCents: 123457,
        status: "posted",
        fingerprint: `rcv-fp-${yearSeq}`,
      },
    });
    expect(await income.suggestIncomeMatches(month.id)).toHaveLength(1);

    await income.recordIncomeReceived({ incomeId: row.id, actualCents: 123457, receivedDate: new Date(Date.UTC(2026, 10, 9)) });

    expect(await income.suggestIncomeMatches(month.id)).toHaveLength(0);
  });

  it("rejects an amount that is zero, negative, or not whole cents", async () => {
    const { row } = await makeIncome({ expectedCents: 100000 });
    const receivedDate = new Date(Date.UTC(2026, 10, 13));

    await expect(income.recordIncomeReceived({ incomeId: row.id, actualCents: 0, receivedDate })).rejects.toThrow();
    await expect(income.recordIncomeReceived({ incomeId: row.id, actualCents: -5, receivedDate })).rejects.toThrow();
    await expect(income.recordIncomeReceived({ incomeId: row.id, actualCents: 10.5, receivedDate })).rejects.toThrow();
    expect((await read(row.id)).actualCents).toBeNull();
  });

  it("rejects an invalid date and a blank id", async () => {
    const { row } = await makeIncome({ expectedCents: 100000 });

    await expect(
      income.recordIncomeReceived({ incomeId: row.id, actualCents: 100, receivedDate: new Date("not a date") }),
    ).rejects.toThrow();
    await expect(
      income.recordIncomeReceived({ incomeId: "  ", actualCents: 100, receivedDate: new Date(Date.UTC(2026, 10, 13)) }),
    ).rejects.toThrow();
    expect((await read(row.id)).actualCents).toBeNull();
  });
});

describe("clearIncomeReceived", () => {
  it("puts a mistaken entry back to expected", async () => {
    const { row } = await makeIncome({ expectedCents: 100000 });
    await income.recordIncomeReceived({ incomeId: row.id, actualCents: 99999, receivedDate: new Date(Date.UTC(2026, 10, 13)) });

    await income.clearIncomeReceived(row.id);

    const after = await read(row.id);
    expect(after.actualCents).toBeNull();
    expect(after.receivedDate).toBeNull();
    expect(after.expectedCents).toBe(100000);
  });
});

describe("summarizeIncome", () => {
  it("totals what is expected and what has arrived, and counts the paychecks received", () => {
    const summary = income.summarizeIncome([
      { expectedCents: 200000, actualCents: 202821 },
      { expectedCents: 200000, actualCents: null },
      { expectedCents: 170000, actualCents: 224197 },
      { expectedCents: 170000, actualCents: null },
    ]);

    expect(summary).toEqual({ expectedCents: 740000, receivedCents: 427018, receivedCount: 2, totalCount: 4 });
  });

  it("is all zeros with no income rows", () => {
    expect(income.summarizeIncome([])).toEqual({ expectedCents: 0, receivedCents: 0, receivedCount: 0, totalCount: 0 });
  });

  it("counts a received amount even when it differs from the plan, above or below", () => {
    const summary = income.summarizeIncome([
      { expectedCents: 100000, actualCents: 50000 },
      { expectedCents: 100000, actualCents: 150000 },
    ]);

    expect(summary.receivedCents).toBe(200000);
    expect(summary.expectedCents).toBe(200000);
  });
});
