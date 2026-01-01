import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as TrendsDataModule from "@/server/budget/trendsData";

let prisma: PrismaClient;
let data: typeof TrendsDataModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  data = await import("@/server/budget/trendsData");
});

afterAll(async () => {
  await prisma.$disconnect();
});

// A synthetic year no real data uses, so the shared test DB's other months never interfere.
const YEAR = 37000;
const NOW = new Date(Date.UTC(YEAR, 5, 15, 18)); // June 15 of that year, Chicago

async function seedMonth(month: number) {
  const budgetMonth = await prisma.budgetMonth.create({ data: { year: YEAR, month, status: "draft" } });
  const group = await prisma.budgetGroup.create({ data: { name: "Food", budgetMonthId: budgetMonth.id } });
  await prisma.budgetLine.create({ data: { name: "Groceries", groupId: group.id, plannedCents: 40000 } });
  await prisma.budgetLine.create({
    data: { name: "Vacation Fund", groupId: group.id, plannedCents: 10000, isSinkingFund: true },
  });
  await prisma.budgetLine.create({
    data: { name: "Savings Pool", groupId: group.id, plannedCents: 5000, isSinkingFund: true, isSavingsPool: true },
  });
  return budgetMonth;
}

describe("loadTrendData", () => {
  it("returns months up to the current one, without Funds or the Savings Pool", async () => {
    await seedMonth(4);
    await seedMonth(5);
    await seedMonth(6);
    await seedMonth(7); // a future month is not history yet

    const { current, months } = await data.loadTrendData(6, NOW);
    expect(current).toEqual({ year: YEAR, month: 6 });
    const mine = months.filter((m) => m.year === YEAR);
    expect(mine.map((m) => m.month)).toEqual([4, 5, 6]);
    for (const m of mine) {
      expect(m.lines).toEqual([{ group: "Food", line: "Groceries", plannedCents: 40000, spentCents: 0 }]);
    }
  });

  it("leaves out months older than the window and the movers' lookback", async () => {
    const { months } = await data.loadTrendData(2, NOW);
    // A 2-month window ending in June reaches back to March for the average (3 extra months).
    const mine = months.filter((m) => m.year === YEAR).map((m) => m.month);
    expect(mine).toEqual([4, 5, 6]);
    const wide = await data.loadTrendData(1, NOW);
    expect(wide.months.filter((m) => m.year === YEAR).map((m) => m.month)).toEqual([4, 5, 6]);
  });
});
