import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as PlaceholdersModule from "@/server/budget/placeholders";
import type { computeLineSpending as ComputeFn } from "@/server/budget/computeLineSpending";
import type { getMoneyFlow as MoneyFlowFn } from "@/server/budget/moneyFlow";
import type * as ReviewQueueModule from "@/server/categorization/reviewQueue";

/**
 * Placeholders ("Accounts Merge Nov"): clearly fake charges that fill EMPTY buckets
 * partway, so a month whose early spending happened somewhere the app couldn't see
 * reads realistically. They have to be easy to spot and easy to remove, and they
 * must never pose as real money moving.
 */

let prisma: PrismaClient;
let ph: typeof PlaceholdersModule;
let computeLineSpending: typeof ComputeFn;
let getMoneyFlow: typeof MoneyFlowFn;
let reviewQueue: typeof ReviewQueueModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ph = await import("@/server/budget/placeholders");
  ({ computeLineSpending } = await import("@/server/budget/computeLineSpending"));
  ({ getMoneyFlow } = await import("@/server/budget/moneyFlow"));
  reviewQueue = await import("@/server/categorization/reviewQueue");
});

afterAll(async () => {
  await prisma.$disconnect();
});

// A synthetic-year range no other file uses, and below adapter.test.ts's (it treats
// the highest year as the "latest" month).
let yearSeq = 23000;
let seq = 0;
const token = () => `${++seq}-${Math.random().toString(36).slice(2, 6)}`;
const spent = async (lineId: string) => (await computeLineSpending(lineId)).spentCents;

async function makeMonth() {
  yearSeq += 1;
  const year = yearSeq;
  const month = await prisma.budgetMonth.create({ data: { year, month: 11, status: "draft" } });
  const group = await prisma.budgetGroup.create({ data: { budgetMonthId: month.id, name: "Placeholder Group" } });
  const savings = await prisma.budgetGroup.create({ data: { budgetMonthId: month.id, name: "Placeholder Savings" } });
  const mk = (name: string, data: Record<string, unknown> = {}) =>
    prisma.budgetLine.create({ data: { groupId: group.id, name: `${name} ${token()}`, ...data } as never });
  const empty = await mk("Empty", { plannedCents: 10000 });
  const emptyOdd = await mk("EmptyOdd", { plannedCents: 3801 }); // rounds
  const used = await mk("Used", { plannedCents: 20000 });
  const noPlan = await mk("NoPlan", { plannedCents: 0 });
  const fund = await prisma.budgetLine.create({ data: { groupId: savings.id, name: `Fund ${token()}`, plannedCents: 5000, isSinkingFund: true } });
  const pool = await prisma.budgetLine.create({ data: { groupId: savings.id, name: `Pool ${token()}`, plannedCents: 5000, isSinkingFund: true, isSavingsPool: true } });
  const account = await prisma.account.create({ data: { name: `Real Account ${token()}` } });
  const batch = await prisma.importBatch.create({ data: { accountId: account.id, fileName: "p", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 } });
  const at = (d: number) => new Date(Date.UTC(year, 10, d));

  async function realCharge(opts: { lineId: string | null; cents: number; day?: number; desc?: string; categorizedBy?: string }) {
    const t = token();
    return prisma.transaction.create({
      data: {
        accountId: account.id,
        importBatchId: batch.id,
        postedDate: at(opts.day ?? 5),
        rawDescription: opts.desc ?? `REAL ${t}`,
        normalizedDesc: (opts.desc ?? `REAL ${t}`).toUpperCase(),
        amountCents: -opts.cents,
        status: "posted",
        fingerprint: `ph-fp-${t}`,
        budgetLineId: opts.lineId,
        categorizedBy: opts.categorizedBy ?? "user",
        reviewed: true,
      },
    });
  }
  return { year, month, empty, emptyOdd, used, noPlan, fund, pool, at, realCharge };
}

describe("fillEmptyBucketsWithPlaceholders", () => {
  it("adds one placeholder charge, half the plan, to each EMPTY regular bucket — and reports what it did", async () => {
    const s = await makeMonth();
    await s.realCharge({ lineId: s.used.id, cents: 1500 }); // not empty
    const label = `Merge ${token()}`;

    const result = await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });

    expect(result.created).toHaveLength(2);
    expect(result.created.find((c) => c.lineName === s.empty.name)?.cents).toBe(5000);
    expect(result.created.find((c) => c.lineName === s.emptyOdd.name)?.cents).toBe(1901); // 3801 / 2, rounded
    expect(result.totalCents).toBe(5000 + 1901);
    await ph.removePlaceholders(label);
  });

  it("leaves alone a bucket that already has spending, one with no plan, a sinking fund, and the Savings Pool", async () => {
    const s = await makeMonth();
    await s.realCharge({ lineId: s.used.id, cents: 1500 });
    const label = `Merge ${token()}`;

    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });

    expect(await spent(s.used.id)).toBe(1500); // untouched
    expect(await spent(s.noPlan.id)).toBe(0);
    expect(await spent(s.fund.id)).toBe(0); // a fund's plan is money saved, not spent
    expect(await spent(s.pool.id)).toBe(0);
    await ph.removePlaceholders(label);
  });

  it("the placeholder counts in the bucket's spending: half used, half remaining", async () => {
    const s = await makeMonth();
    const label = `Merge ${token()}`;

    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });

    const result = await computeLineSpending(s.empty.id);
    expect(result.spentCents).toBe(5000);
    expect(result.remainingCents).toBe(5000);
    await ph.removePlaceholders(label);
  });

  it("is safe to run twice: a filled bucket is no longer empty, so nothing is added again", async () => {
    const s = await makeMonth();
    const label = `Merge ${token()}`;

    const first = await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });
    const second = await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });

    expect(first.created.length).toBeGreaterThan(0);
    expect(second).toEqual({ created: [], totalCents: 0 });
    expect(await spent(s.empty.id)).toBe(5000); // not 10000
    await ph.removePlaceholders(label);
  });

  it("makes obviously fake rows: named for what they are, posted, reviewed, negative, on the estimates account", async () => {
    const s = await makeMonth();
    const label = `Merge ${token()}`;

    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });

    const row = await prisma.transaction.findFirstOrThrow({ where: { budgetLineId: s.empty.id, categorizedBy: "placeholder" }, include: { account: true } });
    expect(row.rawDescription).toBe(label);
    expect(row.merchant).toBe(label);
    expect(row.normalizedDesc).toBe(label.toUpperCase());
    expect(row.amountCents).toBe(-5000);
    expect(row.status).toBe("posted");
    expect(row.reviewed).toBe(true);
    expect(row.postedDate.getTime()).toBe(s.at(14).getTime());
    expect(row.account.name).toBe(ph.PLACEHOLDER_ACCOUNT_NAME);
    await ph.removePlaceholders(label);
  });

  it("never lands in the Review Queue to be sorted", async () => {
    const s = await makeMonth();
    const label = `Merge ${token()}`;
    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });

    const pending = await reviewQueue.listPendingReview();

    expect(pending.some((t) => t.rawDescription === label)).toBe(false);
    await ph.removePlaceholders(label);
  });

  it("accepts a different fraction, and refuses a bad date, blank name or fraction", async () => {
    const s = await makeMonth();
    const label = `Merge ${token()}`;
    const quarter = await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14), fraction: 0.25 });
    expect(quarter.created.find((c) => c.lineName === s.empty.name)?.cents).toBe(2500);
    await ph.removePlaceholders(label);

    const base = { budgetMonthId: s.month.id, label: "X", date: s.at(14) };
    await expect(ph.fillEmptyBucketsWithPlaceholders({ ...base, date: new Date(Date.UTC(s.year, 11, 1)) })).rejects.toThrow(/inside this budget month/);
    await expect(ph.fillEmptyBucketsWithPlaceholders({ ...base, date: new Date(Date.UTC(s.year - 1, 10, 14)) })).rejects.toThrow(/inside this budget month/);
    await expect(ph.fillEmptyBucketsWithPlaceholders({ ...base, label: "   " })).rejects.toThrow();
    await expect(ph.fillEmptyBucketsWithPlaceholders({ ...base, fraction: 0 })).rejects.toThrow();
    await expect(ph.fillEmptyBucketsWithPlaceholders({ ...base, fraction: 1.5 })).rejects.toThrow();
    expect(await prisma.transaction.count({ where: { categorizedBy: "placeholder", budgetLineId: s.empty.id } })).toBe(0);
  });
});

describe("placeholders stay out of places that show real things", () => {
  it("the Money in & out chart leaves them out of money out, and reports the estimate separately", async () => {
    const s = await makeMonth();
    await s.realCharge({ lineId: s.used.id, cents: 1500, day: 3 });
    const label = `Merge ${token()}`;
    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });

    const flow = await getMoneyFlow(s.month.id);

    expect(flow.totalOutCents).toBe(1500); // only the real charge
    expect(flow.days[13].outCents).toBe(0); // no fake jump on the 14th
    expect(flow.estimatedOutCents).toBe(5000 + 1901);
    await ph.removePlaceholders(label);
  });

  it("a receipt is never offered a placeholder to link to, even one that matches its store and total", async () => {
    const { listCandidateTransactionsForManualLink } = reviewQueue;
    const s = await makeMonth();
    const label = `Merge ${token()}`;
    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });
    const receipt = await prisma.receipt.create({
      data: { imagePath: `ph-${token()}.jpg`, status: "unmatched", merchant: label, totalCents: 5000 },
    });

    const candidates = await listCandidateTransactionsForManualLink(receipt);

    expect(candidates.some((c) => c.rawDescription === label)).toBe(false);
    await ph.removePlaceholders(label);
  });
});

describe("removePlaceholders", () => {
  it("deletes the placeholders and the estimates account once nothing is left, restoring the empty buckets", async () => {
    const s = await makeMonth();
    await s.realCharge({ lineId: s.used.id, cents: 1500 }); // so only the two empty buckets are filled
    const label = `Merge ${token()}`;
    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });
    expect(await spent(s.empty.id)).toBe(5000);

    const result = await ph.removePlaceholders(label);

    expect(result.removed).toBe(2);
    expect(await spent(s.empty.id)).toBe(0);
    expect(await prisma.transaction.count({ where: { rawDescription: label } })).toBe(0);
    // The estimates account goes with them (this assertion needs no other test's placeholders left over).
    expect(await prisma.account.count({ where: { name: ph.PLACEHOLDER_ACCOUNT_NAME } })).toBe(0);
  });

  it("only removes THIS name's placeholders, keeping the account while others remain", async () => {
    const s = await makeMonth();
    await s.realCharge({ lineId: s.used.id, cents: 1500 });
    const keep = `Keep ${token()}`;
    const drop = `Drop ${token()}`;
    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label: keep, date: s.at(14) });
    // Fill again under a different name: the buckets are no longer empty, so make fresh ones.
    const t = await makeMonth();
    await t.realCharge({ lineId: t.used.id, cents: 1500 });
    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: t.month.id, label: drop, date: t.at(14) });

    await ph.removePlaceholders(drop);

    expect(await prisma.transaction.count({ where: { rawDescription: keep, categorizedBy: "placeholder" } })).toBe(2);
    expect(await prisma.transaction.count({ where: { rawDescription: drop } })).toBe(0);
    expect(await prisma.account.count({ where: { name: ph.PLACEHOLDER_ACCOUNT_NAME } })).toBe(1);
    await ph.removePlaceholders(keep);
  });

  it("never touches a real transaction, even one that happens to share the name", async () => {
    const s = await makeMonth();
    const label = `Merge ${token()}`;
    const real = await s.realCharge({ lineId: s.used.id, cents: 999, desc: label, categorizedBy: "user" });
    await ph.fillEmptyBucketsWithPlaceholders({ budgetMonthId: s.month.id, label, date: s.at(14) });

    await ph.removePlaceholders(label);

    expect(await prisma.transaction.count({ where: { id: real.id } })).toBe(1);
  });
});
