import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as CountsTowardModule from "@/server/budget/countsTowardMonth";
import type { computeLineSpending as ComputeFn } from "@/server/budget/computeLineSpending";
import type { getMoneyFlow as MoneyFlowFn } from "@/server/budget/moneyFlow";
import type { rollForwardMonth as RollForwardFn } from "@/server/budget/rollForwardMonth";
import {
  countsTowardLabel,
  countsTowardOptions,
  selectedCountsTowardValue,
} from "@/server/budget/countsTowardOptions";

/**
 * Rent is paid on the 28th-30th for the NEXT month. By bank date the Oct 28
 * payment is October's, so November shows $0 against its plan. "Counts toward"
 * lets a charge say which month's spending it belongs to, without changing the
 * bank's date (which the dedup fingerprint depends on).
 */

let prisma: PrismaClient;
let cm: typeof CountsTowardModule;
let computeLineSpending: typeof ComputeFn;
let getMoneyFlow: typeof MoneyFlowFn;
let rollForwardMonth: typeof RollForwardFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  cm = await import("@/server/budget/countsTowardMonth");
  ({ computeLineSpending } = await import("@/server/budget/computeLineSpending"));
  ({ getMoneyFlow } = await import("@/server/budget/moneyFlow"));
  ({ rollForwardMonth } = await import("@/server/budget/rollForwardMonth"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// A synthetic-year range no other file uses, and below adapter.test.ts's (it treats
// the highest year as the "latest" month).
let yearSeq = 22000;
let seq = 0;
const token = () => `${++seq}-${Math.random().toString(36).slice(2, 6)}`;

/** October and November of one synthetic year, each with the same logical "Rent" line. */
async function makeOctNov() {
  yearSeq += 1;
  const year = yearSeq;
  const lineName = `Rent ${token()}`;
  const make = async (month: number) => {
    const budgetMonth = await prisma.budgetMonth.create({ data: { year, month, status: "draft" } });
    const group = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Counts Toward Group" } });
    const line = await prisma.budgetLine.create({ data: { groupId: group.id, name: lineName, plannedCents: 188000 } });
    return { budgetMonth, line };
  };
  const oct = await make(10);
  const nov = await make(11);
  const account = await prisma.account.create({ data: { name: `CT Account ${token()}` } });
  const batch = await prisma.importBatch.create({
    data: { accountId: account.id, fileName: "ct", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
  });

  async function payment(opts: { month: number; day: number; cents: number; lineId: string; excluded?: boolean }) {
    const t = token();
    return prisma.transaction.create({
      data: {
        accountId: account.id,
        importBatchId: batch.id,
        postedDate: new Date(Date.UTC(year, opts.month - 1, opts.day)),
        rawDescription: `ASPIRE ${t}`,
        normalizedDesc: `ASPIRE ${t}`,
        amountCents: -opts.cents,
        status: "posted",
        fingerprint: `ct-fp-${t}`,
        budgetLineId: opts.lineId,
        excludedFromBudget: opts.excluded ?? false,
      },
    });
  }
  return { year, oct, nov, payment };
}

const monthStart = (year: number, month: number) => new Date(Date.UTC(year, month - 1, 1));
const spent = async (lineId: string) => (await computeLineSpending(lineId)).spentCents;

describe("setCountsTowardMonth", () => {
  it("marks a charge as counting toward another month, leaving its bank date alone", async () => {
    const { year, oct, payment } = await makeOctNov();
    const rent = await payment({ month: 10, day: 28, cents: 187958, lineId: oct.line.id });

    const result = await cm.setCountsTowardMonth({ transactionId: rent.id, month: `${year}-11` });

    expect(result).toEqual({ ok: true, countsTowardMonth: monthStart(year, 11) });
    const after = await prisma.transaction.findUniqueOrThrow({ where: { id: rent.id } });
    expect(after.countsTowardMonth?.getTime()).toBe(monthStart(year, 11).getTime());
    expect(after.postedDate.getTime()).toBe(rent.postedDate.getTime()); // the bank's date, untouched
    expect(after.fingerprint).toBe(rent.fingerprint); // and so is the dedup fingerprint
  });

  it("clears with a blank or null month, and stores 'the month it posted' as no override at all", async () => {
    const { year, oct, payment } = await makeOctNov();
    const rent = await payment({ month: 10, day: 28, cents: 100000, lineId: oct.line.id });
    await cm.setCountsTowardMonth({ transactionId: rent.id, month: `${year}-11` });

    await cm.setCountsTowardMonth({ transactionId: rent.id, month: "" });
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: rent.id } })).countsTowardMonth).toBeNull();

    await cm.setCountsTowardMonth({ transactionId: rent.id, month: `${year}-11` });
    await cm.setCountsTowardMonth({ transactionId: rent.id, month: null });
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: rent.id } })).countsTowardMonth).toBeNull();

    // Choosing the month it posted in is the default: one representation, null.
    await cm.setCountsTowardMonth({ transactionId: rent.id, month: `${year}-10` });
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: rent.id } })).countsTowardMonth).toBeNull();
  });

  it("rejects a malformed month and an unknown transaction, changing nothing", async () => {
    const { oct, payment } = await makeOctNov();
    const rent = await payment({ month: 10, day: 28, cents: 100000, lineId: oct.line.id });

    for (const bad of ["2026-13", "2026-00", "26-11", "November", "2026-1"]) {
      expect((await cm.setCountsTowardMonth({ transactionId: rent.id, month: bad })).ok).toBe(false);
    }
    expect((await cm.setCountsTowardMonth({ transactionId: "does-not-exist", month: "2026-11" })).ok).toBe(false);
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: rent.id } })).countsTowardMonth).toBeNull();
  });
});

describe("spending counts a charge in the month it is marked for", () => {
  it("rent paid Oct 28 for November counts in November, not October", async () => {
    const { year, oct, nov, payment } = await makeOctNov();
    const rent = await payment({ month: 10, day: 28, cents: 187958, lineId: oct.line.id });
    expect(await spent(oct.line.id)).toBe(187958); // by bank date: October's
    expect(await spent(nov.line.id)).toBe(0);

    await cm.setCountsTowardMonth({ transactionId: rent.id, month: `${year}-11` });

    expect(await spent(nov.line.id)).toBe(187958);
    expect(await spent(oct.line.id)).toBe(0);
  });

  it("counts it exactly once across the months — never twice, never zero times", async () => {
    const { year, oct, nov, payment } = await makeOctNov();
    // Sep-30-style and Oct-28-style payments: one for each month.
    const forOct = await payment({ month: 9, day: 30, cents: 187793, lineId: oct.line.id });
    const forNov = await payment({ month: 10, day: 28, cents: 187958, lineId: oct.line.id });
    await cm.setCountsTowardMonth({ transactionId: forOct.id, month: `${year}-10` });
    await cm.setCountsTowardMonth({ transactionId: forNov.id, month: `${year}-11` });

    expect(await spent(oct.line.id)).toBe(187793);
    expect(await spent(nov.line.id)).toBe(187958);
  });

  it("leaves a charge with no override in the month it posted, as before", async () => {
    const { oct, nov, payment } = await makeOctNov();
    await payment({ month: 10, day: 5, cents: 5000, lineId: oct.line.id });
    await payment({ month: 11, day: 3, cents: 7000, lineId: nov.line.id });

    expect(await spent(oct.line.id)).toBe(5000);
    expect(await spent(nov.line.id)).toBe(7000);
  });

  it("an excluded charge still counts nowhere, override or not", async () => {
    const { year, oct, nov, payment } = await makeOctNov();
    const rent = await payment({ month: 10, day: 28, cents: 187958, lineId: oct.line.id, excluded: true });
    await cm.setCountsTowardMonth({ transactionId: rent.id, month: `${year}-11` });

    expect(await spent(nov.line.id)).toBe(0);
    expect(await spent(oct.line.id)).toBe(0);
  });

  it("applies to a reconciled receipt's line items too (their charge's month decides)", async () => {
    const { year, oct, nov, payment } = await makeOctNov();
    const charge = await payment({ month: 10, day: 28, cents: 8000, lineId: oct.line.id });
    const receipt = await prisma.receipt.create({
      data: { imagePath: `ct-${token()}.jpg`, status: "reconciled", transactionId: charge.id },
    });
    await prisma.receiptLineItem.create({ data: { receiptId: receipt.id, name: "ITEM", lineTotalCents: 2500, budgetLineId: oct.line.id } });
    await cm.setCountsTowardMonth({ transactionId: charge.id, month: `${year}-11` });

    expect(await spent(nov.line.id)).toBe(2500);
    expect(await spent(oct.line.id)).toBe(0);
  });

  it("the roll-forward's Savings Pool sweep uses the same month rule", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const budgetMonth = await prisma.budgetMonth.create({ data: { year, month: 10, status: "draft" } });
    const g1 = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Sweep Group CT" } });
    const g2 = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Savings/Sinking" } });
    const line = await prisma.budgetLine.create({ data: { groupId: g1.id, name: `Rent CT ${token()}`, plannedCents: 200000 } });
    await prisma.budgetLine.create({ data: { groupId: g2.id, name: "Savings Pool", isSinkingFund: true, isSavingsPool: true, sinkingBalanceCents: 0 } });
    const account = await prisma.account.create({ data: { name: `CT Sweep ${token()}` } });
    const batch = await prisma.importBatch.create({ data: { accountId: account.id, fileName: "s", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 } });
    const t = token();
    const rent = await prisma.transaction.create({
      data: { accountId: account.id, importBatchId: batch.id, postedDate: new Date(Date.UTC(year, 9, 28)), rawDescription: `R ${t}`, normalizedDesc: `R ${t}`, amountCents: -150000, status: "posted", fingerprint: `s-fp-${t}`, budgetLineId: line.id },
    });
    // Paid Oct 28, but for NOVEMBER: so October's leftover is the whole plan.
    await cm.setCountsTowardMonth({ transactionId: rent.id, month: `${year}-11` });

    const result = await rollForwardMonth(budgetMonth.id);

    const pool = await prisma.budgetLine.findFirstOrThrow({ where: { isSavingsPool: true, group: { budgetMonthId: result.budgetMonthId } } });
    expect(pool.sinkingBalanceCents).toBe(200000); // not 50000, which counting it in October would give
  });
});

describe("the Money in & out chart keeps the real date", () => {
  it("still shows the money leaving on the day it posted, whatever month the charge counts toward", async () => {
    const { year, oct, payment } = await makeOctNov();
    const rent = await payment({ month: 10, day: 28, cents: 187958, lineId: oct.line.id });
    await cm.setCountsTowardMonth({ transactionId: rent.id, month: `${year}-11` });

    const october = await getMoneyFlow(oct.budgetMonth.id);

    expect(october.days[27].outCents).toBe(187958); // Oct 28: that is when the money moved
  });
});

describe("countsTowardOptions", () => {
  const posted = new Date(Date.UTC(2026, 9, 28)); // Oct 28, 2026

  it("offers the month before, the month it posted in (the default), and the month after", () => {
    expect(countsTowardOptions(posted, null)).toEqual([
      { value: "2026-09", label: "September 2026" },
      { value: "", label: "October 2026 (when it posted)" },
      { value: "2026-11", label: "November 2026" },
    ]);
  });

  it("wraps across years at both ends", () => {
    expect(countsTowardOptions(new Date(Date.UTC(2026, 11, 30)), null).map((o) => o.value)).toEqual(["2026-11", "", "2027-01"]);
    expect(countsTowardOptions(new Date(Date.UTC(2026, 0, 2)), null).map((o) => o.value)).toEqual(["2025-12", "", "2026-02"]);
  });

  it("keeps an override set to some other month in the list so it never vanishes from the control", () => {
    const options = countsTowardOptions(posted, new Date(Date.UTC(2027, 1, 1)));
    expect(options.at(-1)).toEqual({ value: "2027-02", label: "February 2027" });
    expect(options).toHaveLength(4);
  });

  it("pre-selects the saved override, or the default when there is none", () => {
    expect(selectedCountsTowardValue(null)).toBe("");
    expect(selectedCountsTowardValue(new Date(Date.UTC(2026, 10, 1)))).toBe("2026-11");
  });

  it("labels a saved override for the row's chip, and nothing when there is none", () => {
    expect(countsTowardLabel(new Date(Date.UTC(2026, 10, 1)))).toBe("November 2026");
    expect(countsTowardLabel(null)).toBeNull();
  });
});
