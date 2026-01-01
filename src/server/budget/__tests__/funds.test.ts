import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type {
  allocateFromPool as AllocateFromPoolFn,
  createFund as CreateFundFn,
  findOrCreateSavingsPool as FindOrCreateSavingsPoolFn,
  getSavingsPool as GetSavingsPoolFn,
  InsufficientPoolBalanceError as InsufficientPoolBalanceErrorClass,
  listFunds as ListFundsFn,
  updateFund as UpdateFundFn,
} from "@/server/budget/funds";

/**
 * docs/DESIGN.md §10.6 Funds & the Savings Pool — createFund/updateFund/
 * listFunds/getSavingsPool/allocateFromPool, exercised independently of
 * rollForwardMonth.ts's accumulation-formula tests (which cover the
 * roll-forward math itself).
 */

let prisma: PrismaClient;
let createFund: typeof CreateFundFn;
let updateFund: typeof UpdateFundFn;
let listFunds: typeof ListFundsFn;
let getSavingsPool: typeof GetSavingsPoolFn;
let findOrCreateSavingsPool: typeof FindOrCreateSavingsPoolFn;
let allocateFromPool: typeof AllocateFromPoolFn;
let InsufficientPoolBalanceError: typeof InsufficientPoolBalanceErrorClass;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({
    createFund,
    updateFund,
    listFunds,
    getSavingsPool,
    findOrCreateSavingsPool,
    allocateFromPool,
    InsufficientPoolBalanceError,
  } = await import("@/server/budget/funds"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let yearSeq = 60000;

async function makeBudgetMonth() {
  yearSeq += 1;
  return prisma.budgetMonth.create({ data: { year: yearSeq, month: 1, status: "draft" } });
}

describe("funds.ts (§10.6)", () => {
  it("createFund creates the Savings/Sinking group and Savings Pool line the first time, and the new Fund line", async () => {
    const budgetMonth = await makeBudgetMonth();

    const fund = await createFund({
      budgetMonthId: budgetMonth.id,
      name: "Christmas 2026",
      icon: "gift",
      targetCents: 50000,
      monthlyContributionCents: 10000,
    });

    expect(fund.isSinkingFund).toBe(true);
    expect(fund.isSavingsPool).toBe(false);
    expect(fund.icon).toBe("gift");
    expect(fund.targetCents).toBe(50000);
    expect(fund.plannedCents).toBe(10000);
    expect(fund.sinkingBalanceCents).toBe(0);

    const group = await prisma.budgetGroup.findFirstOrThrow({
      where: { budgetMonthId: budgetMonth.id, name: "Savings/Sinking" },
    });
    expect(fund.groupId).toBe(group.id);

    const pool = await prisma.budgetLine.findFirstOrThrow({ where: { groupId: group.id, isSavingsPool: true } });
    expect(pool.sinkingBalanceCents).toBe(0);
    expect(pool.id).not.toBe(fund.id);
  });

  it("createFund reuses an existing Savings/Sinking group rather than creating a duplicate", async () => {
    const budgetMonth = await makeBudgetMonth();
    await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Savings/Sinking", sortOrder: 3 } });

    await createFund({
      budgetMonthId: budgetMonth.id,
      name: "New Dog",
      icon: "dog",
      targetCents: 100000,
      monthlyContributionCents: 5000,
    });

    const groups = await prisma.budgetGroup.findMany({
      where: { budgetMonthId: budgetMonth.id, name: "Savings/Sinking" },
    });
    expect(groups).toHaveLength(1);
  });

  it("createFund rejects an icon outside the curated set and a non-positive target", async () => {
    const budgetMonth = await makeBudgetMonth();

    await expect(
      createFund({
        budgetMonthId: budgetMonth.id,
        name: "Bad icon",
        icon: "not-a-real-icon",
        targetCents: 1000,
        monthlyContributionCents: 0,
      }),
    ).rejects.toThrow();

    await expect(
      createFund({
        budgetMonthId: budgetMonth.id,
        name: "Bad target",
        icon: "gift",
        targetCents: 0,
        monthlyContributionCents: 0,
      }),
    ).rejects.toThrow();
  });

  it("updateFund partially edits name/icon/targetCents, e.g. giving a pre-existing icon-less sinking fund its first icon+goal", async () => {
    const budgetMonth = await makeBudgetMonth();
    const group = await prisma.budgetGroup.create({
      data: { budgetMonthId: budgetMonth.id, name: "Savings/Sinking", sortOrder: 0 },
    });
    const legacyFund = await prisma.budgetLine.create({
      data: { groupId: group.id, name: "Vacation", isSinkingFund: true, sinkingBalanceCents: 12000 },
    });
    expect(legacyFund.icon).toBeNull();
    expect(legacyFund.targetCents).toBeNull();

    const updated = await updateFund({ budgetLineId: legacyFund.id, icon: "plane", targetCents: 200000 });
    expect(updated.icon).toBe("plane");
    expect(updated.targetCents).toBe(200000);
    expect(updated.name).toBe("Vacation"); // untouched — name wasn't passed
    expect(updated.sinkingBalanceCents).toBe(12000); // untouched
  });

  it("listFunds returns real Funds only, excluding the Savings Pool line", async () => {
    const budgetMonth = await makeBudgetMonth();
    await createFund({
      budgetMonthId: budgetMonth.id,
      name: "Christmas",
      icon: "gift",
      targetCents: 50000,
      monthlyContributionCents: 0,
    });
    await createFund({
      budgetMonthId: budgetMonth.id,
      name: "New Dog",
      icon: "dog",
      targetCents: 100000,
      monthlyContributionCents: 0,
    });

    const funds = await listFunds(budgetMonth.id);
    expect(funds.map((f) => f.name).sort()).toEqual(["Christmas", "New Dog"]);
    expect(funds.every((f) => !f.isSavingsPool)).toBe(true);
  });

  it("getSavingsPool returns null before any Fund has been created, and the pool line after", async () => {
    const budgetMonth = await makeBudgetMonth();
    expect(await getSavingsPool(budgetMonth.id)).toBeNull();

    await createFund({
      budgetMonthId: budgetMonth.id,
      name: "Christmas",
      icon: "gift",
      targetCents: 50000,
      monthlyContributionCents: 0,
    });

    const pool = await getSavingsPool(budgetMonth.id);
    expect(pool).not.toBeNull();
    expect(pool!.isSavingsPool).toBe(true);
  });

  it("allocateFromPool moves money from the pool into a fund, decrementing one and incrementing the other", async () => {
    const budgetMonth = await makeBudgetMonth();
    const fund = await createFund({
      budgetMonthId: budgetMonth.id,
      name: "Christmas",
      icon: "gift",
      targetCents: 50000,
      monthlyContributionCents: 0,
    });
    const pool = await findOrCreateSavingsPool(budgetMonth.id);
    await prisma.budgetLine.update({ where: { id: pool.id }, data: { sinkingBalanceCents: 20000 } });

    await allocateFromPool({ poolLineId: pool.id, fundLineId: fund.id, amountCents: 7500 });

    const updatedPool = await prisma.budgetLine.findUniqueOrThrow({ where: { id: pool.id } });
    const updatedFund = await prisma.budgetLine.findUniqueOrThrow({ where: { id: fund.id } });
    expect(updatedPool.sinkingBalanceCents).toBe(12500);
    expect(updatedFund.sinkingBalanceCents).toBe(7500);
  });

  it("allocateFromPool rejects moving more than the pool's current balance, leaving both lines unchanged", async () => {
    const budgetMonth = await makeBudgetMonth();
    const fund = await createFund({
      budgetMonthId: budgetMonth.id,
      name: "Christmas",
      icon: "gift",
      targetCents: 50000,
      monthlyContributionCents: 0,
    });
    const pool = await findOrCreateSavingsPool(budgetMonth.id);
    await prisma.budgetLine.update({ where: { id: pool.id }, data: { sinkingBalanceCents: 5000 } });

    await expect(
      allocateFromPool({ poolLineId: pool.id, fundLineId: fund.id, amountCents: 5001 }),
    ).rejects.toThrow(InsufficientPoolBalanceError);

    const unchangedPool = await prisma.budgetLine.findUniqueOrThrow({ where: { id: pool.id } });
    const unchangedFund = await prisma.budgetLine.findUniqueOrThrow({ where: { id: fund.id } });
    expect(unchangedPool.sinkingBalanceCents).toBe(5000);
    expect(unchangedFund.sinkingBalanceCents).toBe(0);
  });
});
