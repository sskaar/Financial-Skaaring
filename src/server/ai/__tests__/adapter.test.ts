import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { buildValidCategoryChoices as BuildValidCategoryChoicesFn } from "@/server/ai/adapter";
import { UNSORTED_GROUP_NAME, UNSORTED_LINE_NAME } from "@/server/budget/unsortedLine";

/**
 * Only `buildValidCategoryChoices` is tested here — it's a pure DB query.
 * `realAiAdapter.categorizeItem` is NEVER exercised by any test (it makes a
 * real network call to the Anthropic API); categorize.ts's own tests
 * (src/server/categorization/__tests__/categorize.test.ts) cover the
 * decision-order logic entirely via a fake AiAdapter.
 */

let prisma: PrismaClient;
let buildValidCategoryChoices: typeof BuildValidCategoryChoicesFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ buildValidCategoryChoices } = await import("@/server/ai/adapter"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// Far above any year other test files use, so this file's months are always the
// "latest" one while it runs (choices are scoped to the latest month).
let seq = 95000;
async function makeMonth() {
  seq += 1;
  return prisma.budgetMonth.create({ data: { year: seq, month: 1, status: "draft" } });
}
async function makeBudgetLine(name: string, budgetMonthId: string) {
  const group = await prisma.budgetGroup.create({
    data: { budgetMonthId, name: "Adapter Test Group" },
  });
  return prisma.budgetLine.create({ data: { groupId: group.id, name } });
}

describe("buildValidCategoryChoices (§9.1/§11.1 two-level union, fresh from the DB)", () => {
  it("includes every ItemCategory (implying its own BudgetLine) AND every BudgetLine directly", async () => {
    const month = await makeMonth();
    const line = await makeBudgetLine("Groceries-ish", month.id);
    const itemCategory = await prisma.itemCategory.create({
      data: { name: `Adapter Category ${seq}`, budgetLineId: line.id },
    });
    const rentLine = await makeBudgetLine("Rent-ish", month.id);

    const choices = await buildValidCategoryChoices();

    const itemCategoryChoice = choices.find((c) => c.key === `item_category:${itemCategory.id}`);
    expect(itemCategoryChoice).toBeDefined();
    expect(itemCategoryChoice?.itemCategoryId).toBe(itemCategory.id);
    expect(itemCategoryChoice?.budgetLineId).toBe(line.id);

    const budgetLineChoice = choices.find((c) => c.key === `budget_line:${rentLine.id}`);
    expect(budgetLineChoice).toBeDefined();
    expect(budgetLineChoice?.itemCategoryId).toBeNull();
    expect(budgetLineChoice?.budgetLineId).toBe(rentLine.id);
  });

  it("offers a line once, from the latest month only — not once per month", async () => {
    const older = await makeMonth();
    const olderPhone = await makeBudgetLine("Phone", older.id);
    const latest = await makeMonth();
    const latestPhone = await makeBudgetLine("Phone", latest.id);

    const choices = await buildValidCategoryChoices();

    expect(choices.some((c) => c.key === `budget_line:${latestPhone.id}`)).toBe(true);
    expect(choices.some((c) => c.key === `budget_line:${olderPhone.id}`)).toBe(false);
  });

  it("never offers the AI the \"I Don't Know\" line", async () => {
    const month = await makeMonth();
    const unsortedGroup = await prisma.budgetGroup.create({
      data: { budgetMonthId: month.id, name: UNSORTED_GROUP_NAME },
    });
    const unsortedLine = await prisma.budgetLine.create({
      data: { groupId: unsortedGroup.id, name: UNSORTED_LINE_NAME },
    });
    const realLine = await makeBudgetLine("Real Line", month.id);

    const choices = await buildValidCategoryChoices();

    expect(choices.some((c) => c.key === `budget_line:${unsortedLine.id}`)).toBe(false);
    expect(choices.some((c) => c.key === `budget_line:${realLine.id}`)).toBe(true);
  });

  it("every choice key is unique", async () => {
    const choices = await buildValidCategoryChoices();
    const keys = choices.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
