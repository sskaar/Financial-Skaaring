/**
 * Seed script (Phase 1).
 *
 * Seeds the starter budget structure per docs/DESIGN.md §10.4:
 *   - one BudgetMonth for the current year/month (America/Chicago), status "draft"
 *   - the default BudgetGroups/BudgetLines
 *   - a starter ItemCategory taxonomy scoped to the budget lines that realistically
 *     receive itemized receipts (Groceries, Restaurants, Body Care, Clothing, Pharmacy)
 *
 * Idempotent: safe to re-run. Uses `upsert` keyed on each model's unique fields
 * (BudgetMonth on [year, month], ItemCategory on `name`) and looks up existing
 * BudgetGroup/BudgetLine rows by (parent id + name) before creating, so re-running
 * this script against an already-seeded database does not create duplicates.
 *
 * Wired up via `prisma.config.ts`'s `migrations.seed`; run with `npx prisma db seed`.
 */
import { prisma } from "../src/server/db";

/** Current {year, month} in America/Chicago, independent of host TZ (CLAUDE.md golden rule 8). */
function currentYearMonthInChicago(now: Date = new Date()): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: process.env.APP_TIMEZONE?.trim() || "America/Chicago",
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);

  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);

  if (!Number.isInteger(year) || !Number.isInteger(month)) {
    throw new Error("Failed to compute current year/month in America/Chicago");
  }

  return { year, month };
}

interface LineSpec {
  name: string;
  isSinkingFund?: boolean;
}

interface GroupSpec {
  name: string;
  lines: LineSpec[];
}

/** DESIGN.md §10.4, verbatim group/line structure, in listed order. */
const BUDGET_STRUCTURE: GroupSpec[] = [
  {
    name: "Giving",
    lines: [{ name: "Tithe/Charity" }, { name: "Gifts" }],
  },
  {
    name: "Food",
    lines: [{ name: "Groceries" }, { name: "Restaurants" }],
  },
  {
    name: "Housing/Utilities",
    lines: [
      { name: "Mortgage/Rent" },
      { name: "Electric" },
      { name: "Gas" },
      { name: "Water" },
      { name: "Internet" },
      { name: "Phone" },
      { name: "Trash" },
    ],
  },
  {
    name: "Transportation",
    lines: [
      { name: "Fuel" },
      { name: "Car Insurance" },
      { name: "Maintenance", isSinkingFund: true },
    ],
  },
  {
    name: "Personal",
    lines: [
      { name: "Body Care" },
      { name: "Clothing" },
      { name: "Fun Money" },
      { name: "Subscriptions" },
    ],
  },
  {
    name: "Lifestyle",
    lines: [{ name: "Entertainment" }, { name: "Games" }, { name: "Hobbies" }, { name: "House Items" }],
  },
  {
    name: "Health",
    lines: [{ name: "Insurance" }, { name: "Medical" }, { name: "Pharmacy" }],
  },
  {
    name: "Savings/Sinking",
    lines: [
      { name: "Emergency Fund" },
      { name: "Christmas", isSinkingFund: true },
      { name: "Vacation", isSinkingFund: true },
    ],
  },
  {
    // "Debt: (as applicable)" — no named lines specified; left empty for the
    // household to add whatever debts apply to them.
    name: "Debt",
    lines: [],
  },
  {
    // The "I Don't Know" parking line — see src/server/budget/unsortedLine.ts.
    name: "Unsorted",
    lines: [{ name: "I Don't Know" }],
  },
];

/**
 * Starter ItemCategory taxonomy, scoped to budget lines that realistically get
 * itemized receipts: Food/Groceries, Food/Restaurants, Personal/Body Care,
 * Personal/Clothing, Health/Pharmacy. Keyed by [groupName, lineName] so each
 * category can be attached to the right BudgetLine after it's created.
 */
const ITEM_CATEGORIES: { groupName: string; lineName: string; categories: string[] }[] = [
  {
    groupName: "Food",
    lineName: "Groceries",
    categories: [
      "Produce",
      "Meat & Seafood",
      "Dairy & Eggs",
      "Bakery",
      "Frozen Foods",
      "Pantry/Dry Goods",
      "Snacks",
      "Beverages",
      "Alcohol",
      "Household Supplies",
      "Baby & Kids",
      "Pet Supplies",
      "Grocery Misc.",
    ],
  },
  {
    groupName: "Food",
    lineName: "Restaurants",
    categories: ["Restaurants", "Fast Food", "Coffee Shop"],
  },
  {
    groupName: "Personal",
    lineName: "Body Care",
    categories: ["Body Care"],
  },
  {
    groupName: "Personal",
    lineName: "Clothing",
    categories: ["Clothing"],
  },
  {
    groupName: "Health",
    lineName: "Pharmacy",
    categories: ["Pharmacy", "Medicine/OTC"],
  },
];

async function main() {
  const { year, month } = currentYearMonthInChicago();

  const budgetMonth = await prisma.budgetMonth.upsert({
    where: { year_month: { year, month } },
    update: {},
    create: { year, month, status: "draft" },
  });

  // Map of "groupName::lineName" -> BudgetLine id, filled in as groups/lines are created.
  const lineIdByKey = new Map<string, string>();

  for (const [groupIndex, groupSpec] of BUDGET_STRUCTURE.entries()) {
    let group = await prisma.budgetGroup.findFirst({
      where: { budgetMonthId: budgetMonth.id, name: groupSpec.name },
    });

    if (!group) {
      group = await prisma.budgetGroup.create({
        data: {
          budgetMonthId: budgetMonth.id,
          name: groupSpec.name,
          sortOrder: groupIndex,
        },
      });
    } else if (group.sortOrder !== groupIndex) {
      group = await prisma.budgetGroup.update({
        where: { id: group.id },
        data: { sortOrder: groupIndex },
      });
    }

    for (const [lineIndex, lineSpec] of groupSpec.lines.entries()) {
      let line = await prisma.budgetLine.findFirst({
        where: { groupId: group.id, name: lineSpec.name },
      });

      if (!line) {
        line = await prisma.budgetLine.create({
          data: {
            groupId: group.id,
            name: lineSpec.name,
            plannedCents: 0,
            isSinkingFund: lineSpec.isSinkingFund ?? false,
            sinkingBalanceCents: 0,
            sortOrder: lineIndex,
          },
        });
      } else if (line.sortOrder !== lineIndex) {
        line = await prisma.budgetLine.update({
          where: { id: line.id },
          data: { sortOrder: lineIndex },
        });
      }

      lineIdByKey.set(`${groupSpec.name}::${lineSpec.name}`, line.id);
    }
  }

  for (const { groupName, lineName, categories } of ITEM_CATEGORIES) {
    const budgetLineId = lineIdByKey.get(`${groupName}::${lineName}`);
    if (!budgetLineId) {
      throw new Error(`Seed error: no BudgetLine found for ${groupName}/${lineName}`);
    }

    for (const categoryName of categories) {
      await prisma.itemCategory.upsert({
        where: { name: categoryName },
        update: { budgetLineId },
        create: { name: categoryName, budgetLineId },
      });
    }
  }

  const [groupCount, lineCount, itemCategoryCount] = await Promise.all([
    prisma.budgetGroup.count({ where: { budgetMonthId: budgetMonth.id } }),
    prisma.budgetLine.count({ where: { group: { budgetMonthId: budgetMonth.id } } }),
    prisma.itemCategory.count(),
  ]);

  console.log(
    `Seeded BudgetMonth ${year}-${String(month).padStart(2, "0")} (${budgetMonth.status}): ` +
      `${groupCount} groups, ${lineCount} lines, ${itemCategoryCount} item categories.`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
