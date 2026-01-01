import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { recomputeFundBalances as RecomputeFn } from "@/server/budget/recomputeFundBalances";

/**
 * A Fund's carried balance is stored when its month is rolled forward (§10.6),
 * so it goes stale when the spending beneath it changes. recomputeFundBalances
 * replays `balance + planned - spent` month by month to put it right.
 */

let prisma: PrismaClient;
let recomputeFundBalances: typeof RecomputeFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ recomputeFundBalances } = await import("@/server/budget/recomputeFundBalances"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// Synthetic years in a range no other file uses (and below adapter.test.ts's, which
// treats the highest year as "latest"), unique per test.
let yearSeq = 17000;
let seq = 0;
const token = () => `${++seq}-${Math.random().toString(36).slice(2, 6)}`;

async function makeFundMonths(opts: { fundName: string; balances: number[]; planned: number }) {
  yearSeq += 1;
  const lines = [];
  for (const [i, balance] of opts.balances.entries()) {
    const month = 6 + i;
    const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month, status: "draft" } });
    const group = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Recompute Group" } });
    lines.push(
      await prisma.budgetLine.create({
        data: {
          groupId: group.id,
          name: opts.fundName,
          plannedCents: opts.planned,
          isSinkingFund: true,
          sinkingBalanceCents: balance,
        },
      }),
    );
  }
  return { year: yearSeq, lines };
}

async function makeCharge(opts: { year: number; month: number; day?: number; cents: number; budgetLineId: string }) {
  const account = await prisma.account.create({
    data: { name: `Recompute Account ${token()}` },
  });
  const batch = await prisma.importBatch.create({
    data: { accountId: account.id, fileName: "r", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
  });
  const t = token();
  return prisma.transaction.create({
    data: {
      accountId: account.id,
      importBatchId: batch.id,
      postedDate: new Date(Date.UTC(opts.year, opts.month - 1, opts.day ?? 10)),
      rawDescription: `RECOMPUTE ${t}`,
      normalizedDesc: `RECOMPUTE ${t}`,
      amountCents: -Math.abs(opts.cents),
      status: "posted",
      fingerprint: `recompute-fp-${t}`,
      budgetLineId: opts.budgetLineId,
    },
  });
}

const balanceOf = async (id: string) => (await prisma.budgetLine.findUniqueOrThrow({ where: { id } })).sinkingBalanceCents;

describe("recomputeFundBalances", () => {
  it("rewrites stale carried balances from the corrected spending, keeping the first month's opening balance", async () => {
    const fundName = `Trip ${token()}`;
    // Stored balances are all stale: 10000 opening, then 10000 and 10000 again.
    const { year, lines } = await makeFundMonths({ fundName, balances: [10000, 10000, 10000], planned: 5000 });
    const [june, july, august] = lines;
    // June: $30 spent on June's own copy.
    await makeCharge({ year, month: 6, cents: 3000, budgetLineId: june.id });
    // July: $200 spent, but the charge points at AUGUST's copy (where categorization aims).
    await makeCharge({ year, month: 7, cents: 20000, budgetLineId: august.id });

    const changes = await recomputeFundBalances();

    // July opens at 10000 + 5000 - 3000 = 12000; August at 12000 + 5000 - 20000 = -3000.
    expect(await balanceOf(june.id)).toBe(10000); // opening balance kept
    expect(await balanceOf(july.id)).toBe(12000);
    expect(await balanceOf(august.id)).toBe(-3000);
    const mine = changes.filter((c) => c.fundName === fundName);
    expect(mine).toEqual([
      { fundName, year, month: 7, fromCents: 10000, toCents: 12000 },
      { fundName, year, month: 8, fromCents: 10000, toCents: -3000 },
    ]);
  });

  it("is idempotent: a second run changes nothing", async () => {
    const fundName = `Idem ${token()}`;
    await makeFundMonths({ fundName, balances: [0, 999, 999], planned: 100 });

    await recomputeFundBalances();
    const second = await recomputeFundBalances();

    expect(second.filter((c) => c.fundName === fundName)).toEqual([]);
  });

  it("changes nothing when the stored balances are already right", async () => {
    const fundName = `Right ${token()}`;
    // 0 -> +5000 planned, nothing spent -> 5000 -> 10000.
    const { lines } = await makeFundMonths({ fundName, balances: [0, 5000, 10000], planned: 5000 });

    const changes = await recomputeFundBalances();

    expect(changes.filter((c) => c.fundName === fundName)).toEqual([]);
    expect(await balanceOf(lines[2].id)).toBe(10000);
  });

  it("never touches a regular line or the Savings Pool", async () => {
    yearSeq += 1;
    const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 6, status: "draft" } });
    const group = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Recompute Other Group" } });
    const next = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 7, status: "draft" } });
    const nextGroup = await prisma.budgetGroup.create({ data: { budgetMonthId: next.id, name: "Recompute Other Group" } });
    const name = `Plain ${token()}`;
    // A regular line carries no balance, but give both months a junk one to prove it is left alone.
    const regularA = await prisma.budgetLine.create({ data: { groupId: group.id, name, plannedCents: 100, sinkingBalanceCents: 7 } });
    const regularB = await prisma.budgetLine.create({ data: { groupId: nextGroup.id, name, plannedCents: 100, sinkingBalanceCents: 9 } });
    const poolName = `Pool ${token()}`;
    const poolA = await prisma.budgetLine.create({ data: { groupId: group.id, name: poolName, isSinkingFund: true, isSavingsPool: true, sinkingBalanceCents: 111 } });
    const poolB = await prisma.budgetLine.create({ data: { groupId: nextGroup.id, name: poolName, isSinkingFund: true, isSavingsPool: true, sinkingBalanceCents: 222 } });

    await recomputeFundBalances();

    expect(await balanceOf(regularA.id)).toBe(7);
    expect(await balanceOf(regularB.id)).toBe(9);
    expect(await balanceOf(poolA.id)).toBe(111);
    expect(await balanceOf(poolB.id)).toBe(222);
  });
});
