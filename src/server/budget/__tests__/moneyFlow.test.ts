import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { getMoneyFlow as GetMoneyFlowFn } from "@/server/budget/moneyFlow";

/**
 * "Money in & out" is real money moving, so it starts from the transactions and
 * follows the app's own rules: transfers and budget-excluded spending are left
 * out, refunds and recoups come off OUT, pending isn't counted, and pay recorded
 * by hand counts once (never on top of a deposit that already counted it).
 */

let prisma: PrismaClient;
let getMoneyFlow: typeof GetMoneyFlowFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ getMoneyFlow } = await import("@/server/budget/moneyFlow"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// A synthetic-year range no other file uses, and below adapter.test.ts's (it treats
// the highest year as the "latest" month).
let yearSeq = 21000;
let seq = 0;
const token = () => `${++seq}-${Math.random().toString(36).slice(2, 6)}`;

async function makeScenario() {
  yearSeq += 1;
  const year = yearSeq;
  const budgetMonth = await prisma.budgetMonth.create({ data: { year, month: 11, status: "draft" } });
  const group = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Flow Group" } });
  const line = await prisma.budgetLine.create({ data: { groupId: group.id, name: `Flow Line ${token()}` } });
  const account = await prisma.account.create({ data: { name: `Flow Account ${token()}` } });
  const batch = await prisma.importBatch.create({
    data: { accountId: account.id, fileName: "f", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
  });
  const at = (m: number, d: number) => new Date(Date.UTC(year, m - 1, d));

  async function tx(opts: {
    month?: number;
    day: number;
    cents: number;
    status?: string;
    categorizedBy?: string | null;
    excluded?: boolean;
    withLine?: boolean;
    recoupCents?: number;
  }) {
    const t = token();
    return prisma.transaction.create({
      data: {
        accountId: account.id,
        importBatchId: batch.id,
        postedDate: at(opts.month ?? 11, opts.day),
        rawDescription: `FLOW ${t}`,
        normalizedDesc: `FLOW ${t}`,
        amountCents: opts.cents,
        status: opts.status ?? "posted",
        fingerprint: `flow-fp-${t}`,
        categorizedBy: opts.categorizedBy ?? null,
        excludedFromBudget: opts.excluded ?? false,
        budgetLineId: opts.withLine ? line.id : null,
        recoupCents: opts.recoupCents ?? 0,
      },
    });
  }

  return { year, budgetMonth, line, at, tx };
}

const dayRow = (flow: Awaited<ReturnType<typeof GetMoneyFlowFn>>, d: number) => flow.days[d - 1];

describe("getMoneyFlow", () => {
  it("has one entry for every day of the month, including quiet ones", async () => {
    const { budgetMonth } = await makeScenario();

    const flow = await getMoneyFlow(budgetMonth.id);

    expect(flow.days).toHaveLength(30); // November
    expect(flow.days[0].day).toBe(1);
    expect(flow.days[29].day).toBe(30);
    expect(flow.totalInCents).toBe(0);
    expect(flow.totalOutCents).toBe(0);
  });

  it("counts deposits as money in and debits as money out, on the day they posted", async () => {
    const { budgetMonth, tx } = await makeScenario();
    await tx({ day: 13, cents: 224197 }); // a paycheck
    await tx({ day: 2, cents: -8666 });
    await tx({ day: 2, cents: -1000 });

    const flow = await getMoneyFlow(budgetMonth.id);

    expect(dayRow(flow, 13)).toEqual({ day: 13, inCents: 224197, outCents: 0 });
    expect(dayRow(flow, 2)).toEqual({ day: 2, inCents: 0, outCents: 9666 });
    expect(flow.totalInCents).toBe(224197);
    expect(flow.totalOutCents).toBe(9666);
  });

  it("leaves out transfers between your own accounts, both legs — they are neither earned nor spent", async () => {
    const { budgetMonth, tx } = await makeScenario();
    await tx({ day: 5, cents: -500000, categorizedBy: "transfer" });
    await tx({ day: 5, cents: 500000, categorizedBy: "transfer" });
    await tx({ day: 6, cents: -1000 }); // an ordinary charge is still counted

    const flow = await getMoneyFlow(budgetMonth.id);

    expect(flow.totalInCents).toBe(0);
    expect(flow.totalOutCents).toBe(1000);
  });

  it("counts a transaction with no provenance at all (NULL is not 'not a transfer' in SQL)", async () => {
    const { budgetMonth, tx } = await makeScenario();
    await tx({ day: 3, cents: -700, categorizedBy: null });
    await tx({ day: 3, cents: -300, categorizedBy: "user" });
    await tx({ day: 3, cents: 5000, categorizedBy: "deposit" });

    const flow = await getMoneyFlow(budgetMonth.id);

    expect(dayRow(flow, 3)).toEqual({ day: 3, inCents: 5000, outCents: 1000 });
  });

  it("leaves out spending excluded from the budget (a wedding, a move), to match the budget's own numbers", async () => {
    const { budgetMonth, tx } = await makeScenario();
    await tx({ day: 7, cents: -250000, excluded: true });
    await tx({ day: 7, cents: -1500 });

    expect((await getMoneyFlow(budgetMonth.id)).totalOutCents).toBe(1500);
  });

  it("does not count pending transactions until they post", async () => {
    const { budgetMonth, tx } = await makeScenario();
    await tx({ day: 8, cents: -9999, status: "pending" });
    await tx({ day: 8, cents: 4000, status: "pending" });

    const flow = await getMoneyFlow(budgetMonth.id);

    expect(flow.totalInCents).toBe(0);
    expect(flow.totalOutCents).toBe(0);
  });

  it("only counts the month's own transactions", async () => {
    const { budgetMonth, tx } = await makeScenario();
    await tx({ month: 10, day: 31, cents: -5000 });
    await tx({ month: 12, day: 1, cents: -6000 });
    await tx({ day: 15, cents: -700 });

    expect((await getMoneyFlow(budgetMonth.id)).totalOutCents).toBe(700);
  });

  it("takes a refund filed under a budget line off money OUT, not into money IN — the same way it comes off that line's spending", async () => {
    const { budgetMonth, tx } = await makeScenario();
    await tx({ day: 4, cents: -5000, withLine: true });
    await tx({ day: 9, cents: 3500, withLine: true }); // a reversed fee

    const flow = await getMoneyFlow(budgetMonth.id);

    expect(flow.totalOutCents).toBe(1500);
    expect(flow.totalInCents).toBe(0);
  });

  it("counts a charge net of what was recouped elsewhere (a $511 withdrawal, $300 won back)", async () => {
    const { budgetMonth, tx } = await makeScenario();
    await tx({ day: 11, cents: -51100, recoupCents: 30000 });

    expect((await getMoneyFlow(budgetMonth.id)).totalOutCents).toBe(21100);
  });
});

describe("getMoneyFlow and pay recorded by hand", () => {
  it("counts a received paycheck that has no bank deposit behind it as money in, on the day received", async () => {
    const { budgetMonth, at } = await makeScenario();
    await prisma.income.create({
      data: { budgetMonthId: budgetMonth.id, source: "Unseen paycheck", expectedCents: 170000, actualCents: 182788, receivedDate: at(11, 13) },
    });

    const flow = await getMoneyFlow(budgetMonth.id);

    expect(dayRow(flow, 13).inCents).toBe(182788);
    expect(flow.manualInCents).toBe(182788);
    expect(flow.totalInCents).toBe(182788);
  });

  it("does NOT count it again when a deposit of the same amount landed the same day (the deposit already counted it)", async () => {
    const { budgetMonth, at, tx } = await makeScenario();
    await tx({ day: 13, cents: 224197 });
    await prisma.income.create({
      data: { budgetMonthId: budgetMonth.id, source: "Matched paycheck", expectedCents: 170000, actualCents: 224197, receivedDate: at(11, 13) },
    });

    const flow = await getMoneyFlow(budgetMonth.id);

    expect(flow.totalInCents).toBe(224197); // once, not twice
    expect(flow.manualInCents).toBe(0);
  });

  it("counts extra income (a bonus added from the calendar) too", async () => {
    const { budgetMonth, at } = await makeScenario();
    await prisma.income.create({
      data: { budgetMonthId: budgetMonth.id, source: "Bonus", expectedCents: 50000, actualCents: 50000, receivedDate: at(11, 20), isExtra: true },
    });

    expect((await getMoneyFlow(budgetMonth.id)).totalInCents).toBe(50000);
  });

  it("ignores an expected paycheck that hasn't arrived, and one received outside the month", async () => {
    const { budgetMonth, at } = await makeScenario();
    await prisma.income.create({ data: { budgetMonthId: budgetMonth.id, source: "Not yet", expectedCents: 200000, expectedDate: at(11, 27) } });
    await prisma.income.create({
      data: { budgetMonthId: budgetMonth.id, source: "Early", expectedCents: 200000, actualCents: 200000, receivedDate: at(10, 30) },
    });

    expect((await getMoneyFlow(budgetMonth.id)).totalInCents).toBe(0);
  });
});
