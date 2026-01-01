import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { AiAdapter, CategorizeResult } from "@/server/ai/adapter";
import type { categorize as CategorizeFn } from "@/server/categorization/categorize";
import type { applyUserCorrection as ApplyUserCorrectionFn } from "@/server/categorization/applyUserCorrection";
import type {
  listAutoSorted as ListAutoSortedFn,
  listPendingReview as ListPendingReviewFn,
} from "@/server/categorization/reviewQueue";
import {
  AI_CONFIDENCE_CEILING,
  CONFIDENCE_HISTORY,
  CONFIDENCE_MERCHANT_EXACT,
  REVIEW_THRESHOLD,
} from "@/server/categorization/constants";

/**
 * docs/DESIGN.md §9.1/§9.4 — the categorization engine's decision order and
 * the exact §9.4 acceptance scenario. Every test here uses a FAKE AiAdapter
 * with canned responses; none ever calls the real Anthropic API (per this
 * phase's non-negotiable testing rule).
 *
 * `prisma`/module functions are imported dynamically inside beforeAll for
 * the same DATABASE_URL-ordering reason as every other DB-backed test file
 * in this repo (src/server/db.ts reads DATABASE_URL at module load).
 */

let prisma: PrismaClient;
let categorize: typeof CategorizeFn;
let applyUserCorrection: typeof ApplyUserCorrectionFn;
let listPendingReview: typeof ListPendingReviewFn;
let listAutoSorted: typeof ListAutoSortedFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ categorize } = await import("@/server/categorization/categorize"));
  ({ applyUserCorrection } = await import("@/server/categorization/applyUserCorrection"));
  ({ listPendingReview, listAutoSorted } = await import("@/server/categorization/reviewQueue"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ---- fixtures ---------------------------------------------------------

let seq = 6000;

async function makeAccount() {
  seq += 1;
  return prisma.account.create({
    data: { name: `Categorize Test Account ${seq}` },
  });
}

async function makeImportBatch(accountId: string) {
  return prisma.importBatch.create({
    data: {
      accountId,
      fileName: "categorize-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
}

async function makeBudgetLine(name = "Test Line") {
  seq += 1;
  const budgetMonth = await prisma.budgetMonth.create({
    data: { year: seq, month: 1, status: "draft" },
  });
  const group = await prisma.budgetGroup.create({
    data: { budgetMonthId: budgetMonth.id, name: "Test Group" },
  });
  return prisma.budgetLine.create({ data: { groupId: group.id, name } });
}

async function makeItemCategory(budgetLineId: string, name?: string) {
  seq += 1;
  return prisma.itemCategory.create({
    data: { name: name ?? `Test Category ${seq}`, budgetLineId },
  });
}

/** A fresh, genuinely-uncategorized Transaction — exactly what a bank sync inserts. */
async function makeUncategorizedTransaction(
  accountId: string,
  importBatchId: string,
  normalizedDesc: string,
) {
  seq += 1;
  return prisma.transaction.create({
    data: {
      accountId,
      importBatchId,
      postedDate: new Date("2026-08-01T00:00:00Z"),
      rawDescription: normalizedDesc,
      normalizedDesc,
      amountCents: -1234,
      status: "posted",
      fingerprint: `categorize-fp-${seq}`,
      budgetLineId: null,
      itemCategoryId: null,
      confidence: null,
      categorizedBy: null,
      reviewed: false,
    },
  });
}

/**
 * CategorizationRule.pattern and (for categorized transactions)
 * Transaction.normalizedDesc are both queried GLOBALLY, not scoped by
 * account — every merchant string that becomes a rule pattern or a
 * *categorized* transaction's normalizedDesc below embeds this so it can't
 * collide with this file's other tests or a concurrently-running test file
 * sharing the same physical SQLite database (see vitest.global-setup.ts).
 */
function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

/**
 * `extractReceipt` is irrelevant to this file's tests (categorize() never
 * calls it) but is a required AiAdapter member as of Phase 4 — stubbed here
 * to satisfy the type, never invoked.
 */
const unusedExtractReceipt: AiAdapter["extractReceipt"] = async () => {
  throw new Error("AiAdapter.extractReceipt should not have been called from categorize() tests");
};

function fakeAdapter(result: CategorizeResult): AiAdapter {
  return { categorizeItem: async () => result, extractReceipt: unusedExtractReceipt };
}

/** Proves a code path never reaches the AI fallback at all. */
const neverCallAdapter: AiAdapter = {
  categorizeItem: async () => {
    throw new Error("AiAdapter.categorizeItem should not have been called");
  },
  extractReceipt: unusedExtractReceipt,
};

// ---- tests --------------------------------------------------------------

describe("categorize() — §9.1 decision order", () => {
  it("(c) AI fallback: no rule, no history -> uses the fake adapter's result, with confidence clamped to the ceiling even if the adapter tries to cheat above it; reviewed=false", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine();
    const itemCategory = await makeItemCategory(line.id);
    const transaction = await makeUncategorizedTransaction(
      account.id,
      batch.id,
      `BRAND NEW MERCHANT ${randomToken()}`,
    );

    const adapter = fakeAdapter({
      itemCategoryId: itemCategory.id,
      budgetLineId: line.id,
      confidence: 0.99, // tries to claim near-certainty
    });

    const outcome = await categorize(
      { kind: "transaction", id: transaction.id, normalizedText: transaction.normalizedDesc },
      adapter,
    );

    expect(outcome.categorizedBy).toBe("ai");
    expect(outcome.confidence).toBe(AI_CONFIDENCE_CEILING);
    expect(outcome.confidence).toBeLessThan(0.99);
    expect(outcome.itemCategoryId).toBe(itemCategory.id);
    expect(outcome.budgetLineId).toBe(line.id);
    expect(outcome.reviewed).toBe(false);

    const persisted = await prisma.transaction.findUniqueOrThrow({
      where: { id: transaction.id },
    });
    expect(persisted.confidence).toBe(AI_CONFIDENCE_CEILING);
    expect(persisted.categorizedBy).toBe("ai");
    expect(persisted.reviewed).toBe(false);
  });

  it("(b) history match: no rule, prior categorized item shares normalizedDesc -> reused at CONFIDENCE_HISTORY, both itemCategoryId and budgetLineId copied; AI never called; categorizedBy is \"history\" (DESIGN.md §6/§9.1 step 2)", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine();
    const itemCategory = await makeItemCategory(line.id);

    const merchant = `REPEAT MERCHANT ${randomToken()}`;
    const priorTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);
    await prisma.transaction.update({
      where: { id: priorTransaction.id },
      data: {
        itemCategoryId: itemCategory.id,
        budgetLineId: line.id,
        confidence: 1.0,
        categorizedBy: "user",
        reviewed: true,
      },
    });

    const newTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);

    const outcome = await categorize(
      { kind: "transaction", id: newTransaction.id, normalizedText: newTransaction.normalizedDesc },
      neverCallAdapter,
    );

    expect(outcome.categorizedBy).toBe("history");
    expect(outcome.confidence).toBe(CONFIDENCE_HISTORY);
    expect(outcome.itemCategoryId).toBe(itemCategory.id);
    expect(outcome.budgetLineId).toBe(line.id);
    // CONFIDENCE_HISTORY (0.85) >= REVIEW_THRESHOLD (0.85) per DESIGN.md
    // §9.1 step 4's literal "confidence < REVIEW_THRESHOLD" wording ->
    // auto-applied, reviewed=true.
    expect(outcome.reviewed).toBe(true);
    expect(REVIEW_THRESHOLD).toBe(CONFIDENCE_HISTORY);
  });

  it("rule match always outranks history AND AI when more than one path could apply (§9.4: 'rule matches always outrank AI guesses')", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const ruleLine = await makeBudgetLine("Rule Line");
    const historyLine = await makeBudgetLine("History Line");

    const merchant = `CONTESTED MERCHANT ${randomToken()}`;
    // A prior categorized transaction exists (would satisfy history match)...
    const priorTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);
    await prisma.transaction.update({
      where: { id: priorTransaction.id },
      data: { budgetLineId: historyLine.id, confidence: 1.0, categorizedBy: "user", reviewed: true },
    });
    // ...but a rule ALSO exists for the same text.
    await prisma.categorizationRule.create({
      data: { matchType: "merchant_exact", pattern: merchant, budgetLineId: ruleLine.id },
    });

    const newTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);
    const outcome = await categorize(
      { kind: "transaction", id: newTransaction.id, normalizedText: newTransaction.normalizedDesc },
      neverCallAdapter,
    );

    expect(outcome.categorizedBy).toBe("rule");
    expect(outcome.confidence).toBe(CONFIDENCE_MERCHANT_EXACT);
    expect(outcome.budgetLineId).toBe(ruleLine.id);
  });

  it("(e) a Rent-style transaction with no applicable ItemCategory can be categorized straight to a BudgetLine (itemCategoryId null) via the RULE path", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const rentLine = await makeBudgetLine("Rent");
    const merchant = `LANDLORD LLC ${randomToken()}`;
    await prisma.categorizationRule.create({
      data: { matchType: "merchant_exact", pattern: merchant, budgetLineId: rentLine.id },
    });

    const transaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);
    const outcome = await categorize(
      { kind: "transaction", id: transaction.id, normalizedText: transaction.normalizedDesc },
      neverCallAdapter,
    );

    expect(outcome.categorizedBy).toBe("rule");
    expect(outcome.itemCategoryId).toBeNull();
    expect(outcome.budgetLineId).toBe(rentLine.id);
  });

  it("(e) a Rent-style transaction with no applicable ItemCategory can be categorized straight to a BudgetLine (itemCategoryId null) via the AI-FALLBACK path", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const electricLine = await makeBudgetLine("Electric");
    const transaction = await makeUncategorizedTransaction(
      account.id,
      batch.id,
      `CITY ELECTRIC CO ${randomToken()}`,
    );

    const adapter = fakeAdapter({
      itemCategoryId: null,
      budgetLineId: electricLine.id,
      confidence: 0.75,
    });
    const outcome = await categorize(
      { kind: "transaction", id: transaction.id, normalizedText: transaction.normalizedDesc },
      adapter,
    );

    expect(outcome.categorizedBy).toBe("ai");
    expect(outcome.itemCategoryId).toBeNull();
    expect(outcome.budgetLineId).toBe(electricLine.id);
    expect(outcome.confidence).toBe(0.75);
    expect(outcome.reviewed).toBe(false);
  });

  it("(g) a refusal/failure from the AI adapter (translated to itemCategoryId/budgetLineId null) results in a graceful uncategorized outcome, not a thrown error", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const transaction = await makeUncategorizedTransaction(
      account.id,
      batch.id,
      `UNPLACEABLE MERCHANT ${randomToken()}`,
    );

    // Exactly what realAiAdapter.categorizeItem returns on stop_reason
    // "refusal" or a null parsed_output — see src/server/ai/adapter.ts.
    const adapter = fakeAdapter({ itemCategoryId: null, budgetLineId: null, confidence: 0 });

    await expect(
      categorize(
        { kind: "transaction", id: transaction.id, normalizedText: transaction.normalizedDesc },
        adapter,
      ),
    ).resolves.toMatchObject({
      itemCategoryId: null,
      budgetLineId: null,
      confidence: 0,
      categorizedBy: "ai",
      reviewed: false,
    });

    const persisted = await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } });
    expect(persisted.budgetLineId).toBeNull();
    expect(persisted.itemCategoryId).toBeNull();
    expect(persisted.reviewed).toBe(false);
  });

  it("(d) full §9.4 acceptance scenario: novel merchant -> AI at <=0.80 (queued) -> user correction -> rule created -> next identical transaction auto-categorized via RULE at >=0.90 and NOT queued", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine("Games");
    const itemCategory = await makeItemCategory(line.id, "Video Games");
    const merchant = `STEAMGAMES${randomToken()}.COM`;

    // Step 1: brand-new merchant, no rule, no history -> AI fallback.
    const firstTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);
    const aiOutcome = await categorize(
      {
        kind: "transaction",
        id: firstTransaction.id,
        normalizedText: firstTransaction.normalizedDesc,
      },
      fakeAdapter({ itemCategoryId: itemCategory.id, budgetLineId: line.id, confidence: 0.7 }),
    );
    expect(aiOutcome.categorizedBy).toBe("ai");
    expect(aiOutcome.confidence).toBeLessThanOrEqual(AI_CONFIDENCE_CEILING);
    expect(aiOutcome.reviewed).toBe(false);

    const pendingBefore = await listPendingReview();
    expect(pendingBefore.some((t) => t.id === firstTransaction.id)).toBe(true);

    // Step 2: user corrects it via the Review Queue's "change" action.
    await applyUserCorrection({
      target: {
        kind: "transaction",
        id: firstTransaction.id,
        normalizedText: firstTransaction.normalizedDesc,
      },
      category: { type: "item_category", itemCategoryId: itemCategory.id },
    });

    // Step 3: a CategorizationRule now exists for this merchant.
    const rule = await prisma.categorizationRule.findFirst({
      where: { matchType: "merchant_exact", pattern: merchant },
    });
    expect(rule).not.toBeNull();
    expect(rule?.itemCategoryId).toBe(itemCategory.id);
    expect(rule?.budgetLineId).toBe(line.id);

    const correctedTransaction = await prisma.transaction.findUniqueOrThrow({
      where: { id: firstTransaction.id },
    });
    expect(correctedTransaction.categorizedBy).toBe("user");
    expect(correctedTransaction.confidence).toBe(1.0);
    expect(correctedTransaction.reviewed).toBe(true);

    // Step 4: a second, identical-description transaction arrives.
    const secondTransaction = await makeUncategorizedTransaction(account.id, batch.id, merchant);
    const secondOutcome = await categorize(
      {
        kind: "transaction",
        id: secondTransaction.id,
        normalizedText: secondTransaction.normalizedDesc,
      },
      neverCallAdapter, // proves the RULE path fires, not AI
    );

    // Step 5: auto-categorized via the RULE path at >=0.90, NOT queued.
    expect(secondOutcome.categorizedBy).toBe("rule");
    expect(secondOutcome.confidence).toBeGreaterThanOrEqual(0.9);
    expect(secondOutcome.itemCategoryId).toBe(itemCategory.id);
    expect(secondOutcome.budgetLineId).toBe(line.id);
    expect(secondOutcome.reviewed).toBe(true);

    const pendingAfter = await listPendingReview();
    expect(pendingAfter.some((t) => t.id === secondTransaction.id)).toBe(false);

    const autoSortedAfter = await listAutoSorted();
    expect(autoSortedAfter.some((t) => t.id === secondTransaction.id)).toBe(true);
  });
});

describe("Review Queue query (§9.3: lowest-confidence-first, reviewed=true excluded)", () => {
  it("sorts reviewed=false items lowest-confidence-first and excludes reviewed=true items entirely", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const line = await makeBudgetLine();

    async function makeScored(confidence: number, categorizedBy: string, reviewed: boolean) {
      seq += 1;
      return prisma.transaction.create({
        data: {
          accountId: account.id,
          importBatchId: batch.id,
          postedDate: new Date("2026-08-01T00:00:00Z"),
          rawDescription: `SCORED ${seq}`,
          normalizedDesc: `SCORED ${seq}`,
          amountCents: -500,
          status: "posted",
          fingerprint: `sort-fp-${seq}`,
          budgetLineId: line.id,
          confidence,
          categorizedBy,
          reviewed,
        },
      });
    }

    const lowConfidence = await makeScored(AI_CONFIDENCE_CEILING, "ai", false); // 0.80
    const midConfidence = await makeScored(0.84, "history", false); // just under threshold
    const highConfidenceAutoApplied = await makeScored(0.95, "rule", true); // excluded

    const pending = await listPendingReview();
    const pendingIds = pending.map((t) => t.id);

    expect(pendingIds).not.toContain(highConfidenceAutoApplied.id);
    expect(pendingIds.indexOf(lowConfidence.id)).toBeGreaterThanOrEqual(0);
    expect(pendingIds.indexOf(midConfidence.id)).toBeGreaterThanOrEqual(0);
    // Lowest confidence first.
    expect(pendingIds.indexOf(lowConfidence.id)).toBeLessThan(pendingIds.indexOf(midConfidence.id));

    const autoSorted = await listAutoSorted();
    expect(autoSorted.some((t) => t.id === highConfidenceAutoApplied.id)).toBe(true);
  });

  it("a skipped transaction sorts to the bottom, behind everything not skipped — even lower-confidence ones", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const skippedLowest = await makeUncategorizedTransaction(account.id, batch.id, "SKIP LOWEST");
    const notSkippedHigher = await makeUncategorizedTransaction(account.id, batch.id, "NOT SKIPPED");
    await prisma.transaction.update({
      where: { id: skippedLowest.id },
      data: { confidence: 0.1, skippedAt: new Date() },
    });
    await prisma.transaction.update({ where: { id: notSkippedHigher.id }, data: { confidence: 0.7 } });

    const ids = (await listPendingReview()).map((t) => t.id);

    // Without the skip, 0.1 would sort ahead of 0.7.
    expect(ids.indexOf(notSkippedHigher.id)).toBeLessThan(ids.indexOf(skippedLowest.id));
  });

  it("among skipped transactions, the most recently skipped is last", async () => {
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const first = await makeUncategorizedTransaction(account.id, batch.id, "SKIPPED FIRST");
    const second = await makeUncategorizedTransaction(account.id, batch.id, "SKIPPED SECOND");
    await prisma.transaction.update({
      where: { id: first.id },
      data: { skippedAt: new Date("2026-11-01T00:00:00Z") },
    });
    await prisma.transaction.update({
      where: { id: second.id },
      data: { skippedAt: new Date("2026-11-02T00:00:00Z") },
    });

    const ids = (await listPendingReview()).map((t) => t.id);

    expect(ids.indexOf(first.id)).toBeLessThan(ids.indexOf(second.id));
  });
});
