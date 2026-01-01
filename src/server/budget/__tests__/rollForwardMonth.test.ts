import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AiAdapter, CategorizeResult, ValidCategoryChoice } from "@/server/ai/adapter";
import type { categorize as CategorizeFn } from "@/server/categorization/categorize";
import type {
  DuplicateBudgetMonthError as DuplicateBudgetMonthErrorClass,
  rollForwardMonth as RollForwardMonthFn,
} from "@/server/budget/rollForwardMonth";

/**
 * docs/DESIGN.md §10.1 rollForwardMonth, with special emphasis on the
 * REPOINTING_ARCHITECTURE requirement from this phase's task brief:
 * ItemCategory.budgetLineId and CategorizationRule.budgetLineId must be
 * re-pointed from the source month's BudgetLine rows to the new month's
 * corresponding rows (matched by group+line name), or every future
 * categorization decision silently misdirects spending into the wrong
 * (old, historical) month's line forever.
 *
 * `prisma`/modules under test are imported dynamically inside beforeAll,
 * matching this repo's established DATABASE_URL-ordering convention
 * (src/server/db.ts reads DATABASE_URL at module load).
 */

let prisma: PrismaClient;
let rollForwardMonth: typeof RollForwardMonthFn;
let DuplicateBudgetMonthError: typeof DuplicateBudgetMonthErrorClass;
let categorize: typeof CategorizeFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ rollForwardMonth, DuplicateBudgetMonthError } = await import("../rollForwardMonth"));
  ({ categorize } = await import("@/server/categorization/categorize"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ---- fixtures ---------------------------------------------------------

let yearSeq = 40000;
let otherSeq = 50000;

function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

interface LineSpec {
  name: string;
  plannedCents: number;
  isSinkingFund?: boolean;
  sinkingBalanceCents?: number;
  isSavingsPool?: boolean;
}
interface GroupSpec {
  name: string;
  lines: LineSpec[];
}
interface IncomeSpec {
  source: string;
  expectedCents: number;
  expectedDate: Date | null;
}

async function makeSourceMonth(opts: { year: number; month: number; groups: GroupSpec[]; incomes?: IncomeSpec[] }) {
  const budgetMonth = await prisma.budgetMonth.create({
    data: { year: opts.year, month: opts.month, status: "draft" },
  });
  const lineIdByKey = new Map<string, string>();

  for (const [groupIndex, groupSpec] of opts.groups.entries()) {
    const group = await prisma.budgetGroup.create({
      data: { budgetMonthId: budgetMonth.id, name: groupSpec.name, sortOrder: groupIndex },
    });
    for (const [lineIndex, lineSpec] of groupSpec.lines.entries()) {
      const line = await prisma.budgetLine.create({
        data: {
          groupId: group.id,
          name: lineSpec.name,
          plannedCents: lineSpec.plannedCents,
          isSinkingFund: lineSpec.isSinkingFund ?? false,
          sinkingBalanceCents: lineSpec.sinkingBalanceCents ?? 0,
          isSavingsPool: lineSpec.isSavingsPool ?? false,
          sortOrder: lineIndex,
        },
      });
      lineIdByKey.set(`${groupSpec.name}::${lineSpec.name}`, line.id);
    }
  }

  for (const income of opts.incomes ?? []) {
    await prisma.income.create({ data: { budgetMonthId: budgetMonth.id, ...income } });
  }

  return { budgetMonth, lineIdByKey };
}

async function findNewLine(budgetMonthId: string, groupName: string, lineName: string) {
  return prisma.budgetLine.findFirstOrThrow({
    where: { name: lineName, group: { budgetMonthId, name: groupName } },
  });
}

async function makeAccount() {
  otherSeq += 1;
  return prisma.account.create({
    data: { name: `Rollforward Test Account ${otherSeq}` },
  });
}
async function makeImportBatch(accountId: string) {
  return prisma.importBatch.create({
    data: {
      accountId,
      fileName: "rollforward-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
}
async function makeUncategorizedTransaction(accountId: string, importBatchId: string, normalizedDesc: string) {
  otherSeq += 1;
  return prisma.transaction.create({
    data: {
      accountId,
      importBatchId,
      postedDate: new Date("2026-08-01T00:00:00Z"),
      rawDescription: normalizedDesc,
      normalizedDesc,
      amountCents: -1000,
      status: "posted",
      fingerprint: `rollforward-fp-${otherSeq}`,
    },
  });
}

/** A posted, already-categorized transaction inside a given (year, month) — for exercising the §10.6 accumulation formulas' spentCents input. */
async function makeSpentTransaction(opts: {
  accountId: string;
  importBatchId: string;
  budgetLineId: string;
  amountCents: number;
  year: number;
  month: number;
}) {
  otherSeq += 1;
  return prisma.transaction.create({
    data: {
      accountId: opts.accountId,
      importBatchId: opts.importBatchId,
      budgetLineId: opts.budgetLineId,
      postedDate: new Date(Date.UTC(opts.year, opts.month - 1, 15)),
      rawDescription: `Rollforward spend ${otherSeq}`,
      normalizedDesc: `ROLLFORWARD SPEND ${otherSeq}`,
      amountCents: -Math.abs(opts.amountCents),
      status: "posted",
      fingerprint: `rollforward-spend-fp-${otherSeq}`,
    },
  });
}

const unusedExtractReceipt: AiAdapter["extractReceipt"] = async () => {
  throw new Error("extractReceipt should not have been called");
};
const neverCallAdapter: AiAdapter = {
  categorizeItem: async () => {
    throw new Error("AiAdapter.categorizeItem should not have been called — expected the RULE path to fire");
  },
  extractReceipt: unusedExtractReceipt,
};

/**
 * A fake AiAdapter that behaves like a real one WOULD for this test's
 * purposes: it picks the validChoices entry matching a known itemCategoryId
 * and returns exactly that choice's (freshly DB-queried, via
 * buildValidCategoryChoices) budgetLineId — rather than a test-hardcoded
 * value. This is what makes the assertion an honest end-to-end proof that
 * ItemCategory.budgetLineId was actually repointed in the database: if
 * rollForwardMonth failed to repoint it, this fake would surface the STALE
 * (old month's) budgetLineId instead.
 */
function fakeAdapterPicking(itemCategoryId: string): AiAdapter {
  return {
    categorizeItem: async ({ validChoices }: { validChoices: ValidCategoryChoice[] }): Promise<CategorizeResult> => {
      const choice = validChoices.find((c) => c.itemCategoryId === itemCategoryId);
      if (!choice) throw new Error(`expected itemCategoryId ${itemCategoryId} not found in validChoices`);
      return { itemCategoryId: choice.itemCategoryId, budgetLineId: choice.budgetLineId, confidence: 0.7 };
    },
    extractReceipt: unusedExtractReceipt,
  };
}

// ---- tests --------------------------------------------------------------

describe("rollForwardMonth (§10.1)", () => {
  it("clones group/line structure (names, plannedCents, isSinkingFund) into a new draft month, applying §10.6's Fund accumulation formula to sinkingBalanceCents", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const { budgetMonth: source } = await makeSourceMonth({
      year,
      month: 3,
      groups: [
        {
          name: "Food",
          lines: [
            { name: "Groceries", plannedCents: 50000 },
            { name: "Restaurants", plannedCents: 15000 },
          ],
        },
        {
          name: "Transportation",
          lines: [{ name: "Maintenance", plannedCents: 10000, isSinkingFund: true, sinkingBalanceCents: 7500 }],
        },
      ],
    });

    const result = await rollForwardMonth(source.id);

    expect(result.year).toBe(year);
    expect(result.month).toBe(4);

    const newMonth = await prisma.budgetMonth.findUniqueOrThrow({
      where: { id: result.budgetMonthId },
      include: { groups: { include: { lines: true } } },
    });
    expect(newMonth.status).toBe("draft");
    expect(newMonth.groups).toHaveLength(2);

    const groceries = await findNewLine(newMonth.id, "Food", "Groceries");
    expect(groceries.plannedCents).toBe(50000);
    expect(groceries.isSinkingFund).toBe(false);

    const maintenance = await findNewLine(newMonth.id, "Transportation", "Maintenance");
    expect(maintenance.plannedCents).toBe(10000);
    expect(maintenance.isSinkingFund).toBe(true);
    // §10.6: newBalance = oldBalance + plannedCents - spentCents. No
    // transactions exist against this line, so spentCents = 0:
    // 7500 + 10000 - 0 = 17500.
    expect(maintenance.sinkingBalanceCents).toBe(17500);

    // The new lines are genuinely new rows, not the same ids as the source's.
    const sourceMaintenance = await prisma.budgetLine.findFirstOrThrow({
      where: { name: "Maintenance", group: { budgetMonthId: source.id } },
    });
    expect(maintenance.id).not.toBe(sourceMaintenance.id);
  });

  it("§10.6: a Fund's own leftover (plannedCents - spentCents) banks into its own balance", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const month = 4;
    const { budgetMonth: source, lineIdByKey } = await makeSourceMonth({
      year,
      month,
      groups: [
        {
          name: "Savings/Sinking",
          lines: [{ name: "Christmas", plannedCents: 20000, isSinkingFund: true, sinkingBalanceCents: 5000 }],
        },
      ],
    });
    const christmasLineId = lineIdByKey.get("Savings/Sinking::Christmas")!;

    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeSpentTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: christmasLineId,
      amountCents: 8000,
      year,
      month,
    });

    const result = await rollForwardMonth(source.id);
    const newChristmas = await findNewLine(result.budgetMonthId, "Savings/Sinking", "Christmas");
    // 5000 (prior balance) + 20000 (planned) - 8000 (spent) = 17000.
    expect(newChristmas.sinkingBalanceCents).toBe(17000);
  });

  it("§10.6: the Savings Pool sweeps the SIGNED net of (plannedCents - spentCents) across regular lines — an overspent line offsets an underspent one, not floored at 0 independently", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const month = 6;
    const { budgetMonth: source, lineIdByKey } = await makeSourceMonth({
      year,
      month,
      groups: [
        {
          name: "Food",
          lines: [
            { name: "Groceries", plannedCents: 20000 }, // underspent by 15000
            { name: "Restaurants", plannedCents: 10000 }, // OVERspent by 5000
          ],
        },
        {
          name: "Savings/Sinking",
          lines: [{ name: "Savings Pool", plannedCents: 0, isSavingsPool: true, sinkingBalanceCents: 1000 }],
        },
      ],
    });
    const groceriesId = lineIdByKey.get("Food::Groceries")!;
    const restaurantsId = lineIdByKey.get("Food::Restaurants")!;

    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeSpentTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: groceriesId,
      amountCents: 5000, // 20000 planned - 5000 spent = +15000 leftover
      year,
      month,
    });
    await makeSpentTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: restaurantsId,
      amountCents: 15000, // 10000 planned - 15000 spent = -5000 (overspent)
      year,
      month,
    });

    const result = await rollForwardMonth(source.id);
    const newPool = await findNewLine(result.budgetMonthId, "Savings/Sinking", "Savings Pool");
    // 1000 (prior) + (15000 + -5000) = 11000 -- proves the sum is signed net,
    // not each line floored at 0 first (which would wrongly give 1000+15000=16000).
    expect(newPool.sinkingBalanceCents).toBe(11000);
  });

  it("the Savings Pool sweep uses the same spend as the dashboard: a recoup shrinks the charge, and an excluded transaction doesn't count at all", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const month = 6;
    const { budgetMonth: source, lineIdByKey } = await makeSourceMonth({
      year,
      month,
      groups: [
        { name: "Fun", lines: [{ name: "Trip Cash", plannedCents: 20000 }] },
        {
          name: "Savings/Sinking",
          lines: [{ name: "Savings Pool", plannedCents: 0, isSavingsPool: true, sinkingBalanceCents: 1000 }],
        },
      ],
    });
    const lineId = lineIdByKey.get("Fun::Trip Cash")!;
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);

    const recouped = await makeSpentTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: lineId,
      amountCents: 5000,
      year,
      month,
    });
    await prisma.transaction.update({ where: { id: recouped.id }, data: { recoupCents: 2000 } });
    const excluded = await makeSpentTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: lineId,
      amountCents: 10000,
      year,
      month,
    });
    await prisma.transaction.update({ where: { id: excluded.id }, data: { excludedFromBudget: true } });

    const result = await rollForwardMonth(source.id);
    const newPool = await findNewLine(result.budgetMonthId, "Savings/Sinking", "Savings Pool");
    // spent = (5000 - 2000 recouped) = 3000; the excluded 10000 is ignored.
    // 1000 prior + (20000 planned - 3000 spent) = 18000.
    expect(newPool.sinkingBalanceCents).toBe(18000);
  });

  it("the Savings Pool sweep nets a credit on a line the same way the dashboard does (a refund is not extra spending)", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const month = 6;
    const { budgetMonth: source, lineIdByKey } = await makeSourceMonth({
      year,
      month,
      groups: [
        { name: "Transportation", lines: [{ name: "Fuel", plannedCents: 20000 }] },
        {
          name: "Savings/Sinking",
          lines: [{ name: "Savings Pool", plannedCents: 0, isSavingsPool: true, sinkingBalanceCents: 1000 }],
        },
      ],
    });
    const fuelId = lineIdByKey.get("Transportation::Fuel")!;
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeSpentTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: fuelId,
      amountCents: 5000,
      year,
      month,
    });
    // A $35 reversal on the same line, stored positive (money in).
    otherSeq += 1;
    await prisma.transaction.create({
      data: {
        accountId: account.id,
        importBatchId: batch.id,
        budgetLineId: fuelId,
        postedDate: new Date(Date.UTC(year, month - 1, 16)),
        rawDescription: `Rollforward refund ${otherSeq}`,
        normalizedDesc: `ROLLFORWARD REFUND ${otherSeq}`,
        amountCents: 3500,
        status: "posted",
        fingerprint: `rollforward-refund-fp-${otherSeq}`,
      },
    });

    const result = await rollForwardMonth(source.id);
    const newPool = await findNewLine(result.budgetMonthId, "Savings/Sinking", "Savings Pool");
    // net spend = 5000 - 3500 = 1500; 1000 prior + (20000 - 1500) = 19500
    // (counting the refund as spending would wrongly give 1000 + 20000 - 8500 = 12500).
    expect(newPool.sinkingBalanceCents).toBe(19500);
  });

  it("the Savings Pool sweep counts a charge dated in the month even when it points at ANOTHER month's copy of the line", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const groups: GroupSpec[] = [
      { name: "Logical Sweep Group", lines: [{ name: "Logical Sweep Line", plannedCents: 20000 }] },
      { name: "Savings/Sinking", lines: [{ name: "Savings Pool", plannedCents: 0, isSavingsPool: true, sinkingBalanceCents: 1000 }] },
    ];
    const { budgetMonth: source } = await makeSourceMonth({ year, month: 6, groups });
    // A later month's copy of the same logical line: where categorization points.
    yearSeq += 1;
    const { lineIdByKey: otherCopy } = await makeSourceMonth({ year: yearSeq, month: 7, groups: [groups[0]] });

    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeSpentTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: otherCopy.get("Logical Sweep Group::Logical Sweep Line")!, // the OTHER month's copy
      amountCents: 6000,
      year, // ...but dated in the source month
      month: 6,
    });

    const result = await rollForwardMonth(source.id);
    const newPool = await findNewLine(result.budgetMonthId, "Savings/Sinking", "Savings Pool");

    // 1000 prior + (20000 planned - 6000 spent). Missing the charge would give 21000.
    expect(newPool.sinkingBalanceCents).toBe(15000);
  });

  it("copies Income with actualCents/receivedDate null and expectedDate shifted into the new month (clamped to its last day)", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const { budgetMonth: source } = await makeSourceMonth({
      year,
      month: 1, // January (31 days) rolling into February (28/29 days) — exercises the clamp.
      groups: [{ name: "Giving", lines: [{ name: "Tithe", plannedCents: 1000 }] }],
      incomes: [
        { source: "Paycheck A", expectedCents: 250000, expectedDate: new Date(Date.UTC(year, 0, 31)) },
        { source: "Paycheck B", expectedCents: 180000, expectedDate: null },
      ],
    });
    // Pre-mark the source incomes as already received, to prove the NEW
    // month's copies reset to unreceived rather than carrying that forward.
    await prisma.income.updateMany({
      where: { budgetMonthId: source.id },
      data: { actualCents: 999, receivedDate: new Date(Date.UTC(year, 0, 31)) },
    });

    const result = await rollForwardMonth(source.id);
    const newIncomes = await prisma.income.findMany({ where: { budgetMonthId: result.budgetMonthId } });
    expect(newIncomes).toHaveLength(2);

    const paycheckA = newIncomes.find((i) => i.source === "Paycheck A")!;
    expect(paycheckA.expectedCents).toBe(250000);
    expect(paycheckA.actualCents).toBeNull();
    expect(paycheckA.receivedDate).toBeNull();
    // Jan 31 -> Feb, clamped to Feb's last day (28, since `year` is a
    // synthetic non-real value — Date.UTC's own leap-year rule still applies
    // consistently either way).
    const expectedFebLastDay = new Date(Date.UTC(year, 2, 0)).getUTCDate();
    expect(paycheckA.expectedDate?.getUTCMonth()).toBe(1); // February
    expect(paycheckA.expectedDate?.getUTCDate()).toBe(expectedFebLastDay);

    const paycheckB = newIncomes.find((i) => i.source === "Paycheck B")!;
    expect(paycheckB.expectedCents).toBe(180000);
    expect(paycheckB.expectedDate).toBeNull();
    expect(paycheckB.actualCents).toBeNull();
  });

  it("REPOINTING: a CategorizationRule pointing at a source-month line is repointed to the new month's line, and categorize() (called for real) assigns the NEW line id to a fresh transaction — proving it end-to-end, not just the raw FK", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const { budgetMonth: source, lineIdByKey } = await makeSourceMonth({
      year,
      month: 5,
      groups: [{ name: "Lifestyle", lines: [{ name: "Games", plannedCents: 5000 }] }],
    });
    const oldGamesLineId = lineIdByKey.get("Lifestyle::Games")!;

    const merchant = `STEAMGAMES${randomToken()}.COM`;
    await prisma.categorizationRule.create({
      data: { matchType: "merchant_exact", pattern: merchant, budgetLineId: oldGamesLineId, itemCategoryId: null },
    });

    const result = await rollForwardMonth(source.id);
    const newGamesLine = await findNewLine(result.budgetMonthId, "Lifestyle", "Games");

    // 1. Raw FK check: the rule itself now points at the new line.
    const repointedRule = await prisma.categorizationRule.findFirstOrThrow({
      where: { matchType: "merchant_exact", pattern: merchant },
    });
    expect(repointedRule.budgetLineId).toBe(newGamesLine.id);
    expect(repointedRule.budgetLineId).not.toBe(oldGamesLineId);

    // 2. End-to-end proof via the REAL categorize() function (Phase 3): a
    // brand-new transaction with this exact merchant text must be
    // categorized via the RULE path (neverCallAdapter proves AI never
    // fires) straight to the NEW month's line — not the old one.
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const freshTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);

    const outcome = await categorize(
      { kind: "transaction", id: freshTransaction.id, normalizedText: merchant },
      neverCallAdapter,
    );

    expect(outcome.categorizedBy).toBe("rule");
    expect(outcome.budgetLineId).toBe(newGamesLine.id);
    expect(outcome.budgetLineId).not.toBe(oldGamesLineId);

    const persisted = await prisma.transaction.findUniqueOrThrow({ where: { id: freshTransaction.id } });
    expect(persisted.budgetLineId).toBe(newGamesLine.id);
  });

  it("REPOINTING: an ItemCategory's budgetLineId pointing at a source-month line is repointed to the new month's line, and categorize()'s AI-fallback path (called for real, picking from freshly-queried validChoices) assigns the NEW line id to a fresh transaction", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const { budgetMonth: source, lineIdByKey } = await makeSourceMonth({
      year,
      month: 7,
      groups: [{ name: "Health", lines: [{ name: "Pharmacy", plannedCents: 3000 }] }],
    });
    const oldPharmacyLineId = lineIdByKey.get("Health::Pharmacy")!;

    otherSeq += 1;
    const itemCategory = await prisma.itemCategory.create({
      data: { name: `Rollforward Medicine ${otherSeq}`, budgetLineId: oldPharmacyLineId },
    });

    const result = await rollForwardMonth(source.id);
    const newPharmacyLine = await findNewLine(result.budgetMonthId, "Health", "Pharmacy");

    // 1. Raw FK check.
    const repointedItemCategory = await prisma.itemCategory.findUniqueOrThrow({ where: { id: itemCategory.id } });
    expect(repointedItemCategory.budgetLineId).toBe(newPharmacyLine.id);
    expect(repointedItemCategory.budgetLineId).not.toBe(oldPharmacyLineId);

    // 2. End-to-end proof via the REAL categorize() function: no rule, no
    // history exists for this brand-new merchant, so it must reach the AI
    // fallback, whose validChoices are built fresh from the DB
    // (buildValidCategoryChoices) — if repointing had failed, this would
    // resolve to the STALE old-month line id instead.
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const merchant = `PHARMACY NOVEL ${randomToken()}`;
    const freshTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);

    const outcome = await categorize(
      { kind: "transaction", id: freshTransaction.id, normalizedText: merchant },
      fakeAdapterPicking(itemCategory.id),
    );

    expect(outcome.categorizedBy).toBe("ai");
    expect(outcome.itemCategoryId).toBe(itemCategory.id);
    expect(outcome.budgetLineId).toBe(newPharmacyLine.id);
    expect(outcome.budgetLineId).not.toBe(oldPharmacyLineId);
  });

  it("guards against rolling forward into a (year, month) that already has a BudgetMonth, with a clear catchable error (not a raw Prisma constraint error)", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const { budgetMonth: source } = await makeSourceMonth({
      year,
      month: 9,
      groups: [{ name: "Giving", lines: [{ name: "Tithe", plannedCents: 1000 }] }],
    });
    // The "next" month already exists (e.g. someone already started it another way).
    await prisma.budgetMonth.create({ data: { year, month: 10, status: "draft" } });

    await expect(rollForwardMonth(source.id)).rejects.toThrow(DuplicateBudgetMonthError);
    await expect(rollForwardMonth(source.id)).rejects.toThrow(/already exists/i);
  });

  it("rolls December forward into January of the following year", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const { budgetMonth: source } = await makeSourceMonth({
      year,
      month: 12,
      groups: [{ name: "Giving", lines: [{ name: "Tithe", plannedCents: 1000 }] }],
    });

    const result = await rollForwardMonth(source.id);
    expect(result.year).toBe(year + 1);
    expect(result.month).toBe(1);
  });
});
