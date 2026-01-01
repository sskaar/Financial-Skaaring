import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { computeLineSpending as ComputeLineSpendingFn } from "@/server/budget/computeLineSpending";

/**
 * docs/DESIGN.md §10.2 computeLineSpending — CLAUDE.md's #1 flagged
 * highest-risk area for this phase (alongside Phase 2's dedup). Every branch
 * of the spec is exercised here, especially the no-double-counting
 * precedence: a transaction reconciled to a receipt contributes ZERO via the
 * transaction-sum path; only its receipt's line items count, toward
 * whichever budget lines THOSE line items are individually assigned to.
 *
 * `prisma`/the module under test are imported dynamically inside beforeAll,
 * matching this repo's established DATABASE_URL-ordering convention for
 * DB-backed test files (src/server/db.ts reads DATABASE_URL at module load).
 */

let prisma: PrismaClient;
let computeLineSpending: typeof ComputeLineSpendingFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ computeLineSpending } = await import("../computeLineSpending"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ---- fixtures ---------------------------------------------------------

// Each test gets its own synthetic "year" (an ever-increasing integer, not a
// real calendar year) so BudgetMonth's @@unique([year, month]) constraint
// never collides across tests sharing the one physical vitest SQLite
// database (see vitest.global-setup.ts) — the same trick other test files in
// this repo use (see categorize.test.ts's makeBudgetLine).
let yearSeq = 20000;
let otherSeq = 30000;

function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

/** A fresh BudgetMonth (June of a unique synthetic year) + one BudgetGroup, for one test's isolated month window. */
async function makeMonth() {
  yearSeq += 1;
  const year = yearSeq;
  const month = 6; // June — gives a real [2026-ish-06-01, 2026-ish-07-01) range to test boundaries against.
  const budgetMonth = await prisma.budgetMonth.create({ data: { year, month, status: "draft" } });
  const group = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Test Group" } });
  return { budgetMonth, group, year, month };
}

async function makeLine(
  groupId: string,
  opts: { name?: string; plannedCents?: number; isSinkingFund?: boolean; sinkingBalanceCents?: number } = {},
) {
  otherSeq += 1;
  return prisma.budgetLine.create({
    data: {
      groupId,
      name: opts.name ?? `Line ${otherSeq}`,
      plannedCents: opts.plannedCents ?? 0,
      isSinkingFund: opts.isSinkingFund ?? false,
      sinkingBalanceCents: opts.sinkingBalanceCents ?? 0,
    },
  });
}

async function makeAccount() {
  otherSeq += 1;
  return prisma.account.create({
    data: { name: `Spending Test Account ${otherSeq}` },
  });
}

async function makeImportBatch(accountId: string) {
  return prisma.importBatch.create({
    data: {
      accountId,
      fileName: "spending-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
}

async function makeTransaction(opts: {
  accountId: string;
  importBatchId: string;
  budgetLineId?: string | null;
  amountCents: number;
  postedDate: Date;
  status?: "posted" | "pending";
  excludedFromBudget?: boolean;
}) {
  otherSeq += 1;
  return prisma.transaction.create({
    data: {
      accountId: opts.accountId,
      importBatchId: opts.importBatchId,
      postedDate: opts.postedDate,
      rawDescription: `SPEND FIXTURE ${otherSeq} ${randomToken()}`,
      normalizedDesc: `SPEND FIXTURE ${otherSeq} ${randomToken()}`,
      amountCents: opts.amountCents,
      status: opts.status ?? "posted",
      fingerprint: `spending-fp-${otherSeq}-${randomToken()}`,
      budgetLineId: opts.budgetLineId ?? null,
      excludedFromBudget: opts.excludedFromBudget ?? false,
    },
  });
}

async function makeReceipt(opts: { status: string; transactionId?: string | null }) {
  otherSeq += 1;
  return prisma.receipt.create({
    data: {
      imagePath: `spending-fixture-${otherSeq}.jpg`,
      status: opts.status,
      transactionId: opts.transactionId ?? null,
    },
  });
}

async function makeLineItem(opts: { receiptId: string; budgetLineId?: string | null; lineTotalCents: number }) {
  otherSeq += 1;
  return prisma.receiptLineItem.create({
    data: {
      receiptId: opts.receiptId,
      name: `Line item ${otherSeq}`,
      lineTotalCents: opts.lineTotalCents,
      budgetLineId: opts.budgetLineId ?? null,
    },
  });
}

function inMonth(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day));
}

// ---- tests --------------------------------------------------------------

/**
 * Two budget months that each carry the SAME logical line (same group name and
 * line name), the way a rolled-forward budget does — plus a charge dated in the
 * FIRST month that points at the SECOND month's copy, which is what
 * categorization produces (it always targets the latest month's copy).
 */
async function makeTwoMonthsWithSameLine() {
  yearSeq += 1;
  const year = yearSeq;
  const lineName = `Logical Line ${otherSeq++}`;
  const make = async (month: number) => {
    const budgetMonth = await prisma.budgetMonth.create({ data: { year, month, status: "draft" } });
    const group = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Logical Group" } });
    const line = await prisma.budgetLine.create({ data: { groupId: group.id, name: lineName, plannedCents: 10000 } });
    return { budgetMonth, group, line };
  };
  const earlier = await make(6);
  const later = await make(7);
  return { year, lineName, earlier, later };
}

describe("computeLineSpending counts a charge in the month it happened, whichever month's copy of the line it points at", () => {
  it("a June charge pointing at July's copy of the line counts in June — and not in July", async () => {
    const { year, earlier, later } = await makeTwoMonthsWithSameLine();
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: later.line.id, // categorization targets the latest month's copy
      amountCents: -4200,
      postedDate: inMonth(year, 6, 10), // ...but the charge happened in June
    });

    expect((await computeLineSpending(earlier.line.id)).spentCents).toBe(4200);
    expect((await computeLineSpending(later.line.id)).spentCents).toBe(0);
  });

  it("is counted exactly once across the months, never twice and never zero times", async () => {
    const { year, earlier, later } = await makeTwoMonthsWithSameLine();
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeTransaction({ accountId: account.id, importBatchId: batch.id, budgetLineId: later.line.id, amountCents: -1000, postedDate: inMonth(year, 6, 3) });
    await makeTransaction({ accountId: account.id, importBatchId: batch.id, budgetLineId: earlier.line.id, amountCents: -2000, postedDate: inMonth(year, 7, 4) });

    const june = (await computeLineSpending(earlier.line.id)).spentCents;
    const july = (await computeLineSpending(later.line.id)).spentCents;

    expect(june).toBe(1000);
    expect(july).toBe(2000);
    expect(june + july).toBe(3000);
  });

  it("does not mix lines that share a name across different groups (Insurance under Transportation vs Health)", async () => {
    yearSeq += 1;
    const year = yearSeq;
    const shared = `Insurance ${otherSeq++}`;
    const budgetMonth = await prisma.budgetMonth.create({ data: { year, month: 6, status: "draft" } });
    const transportation = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Transportation (logical test)" } });
    const health = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Health (logical test)" } });
    const carInsurance = await prisma.budgetLine.create({ data: { groupId: transportation.id, name: shared } });
    const healthInsurance = await prisma.budgetLine.create({ data: { groupId: health.id, name: shared } });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeTransaction({ accountId: account.id, importBatchId: batch.id, budgetLineId: carInsurance.id, amountCents: -9000, postedDate: inMonth(year, 6, 5) });

    expect((await computeLineSpending(carInsurance.id)).spentCents).toBe(9000);
    expect((await computeLineSpending(healthInsurance.id)).spentCents).toBe(0);
  });

  it("a charge in a month with no budget yet counts nowhere, and starts counting the moment that month exists", async () => {
    const { year, lineName, later } = await makeTwoMonthsWithSameLine();
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeTransaction({ accountId: account.id, importBatchId: batch.id, budgetLineId: later.line.id, amountCents: -3300, postedDate: inMonth(year, 8, 2) });

    expect((await computeLineSpending(later.line.id)).spentCents).toBe(0); // July's copy: wrong month

    // The household rolls forward into August: the same-named line appears.
    const august = await prisma.budgetMonth.create({ data: { year, month: 8, status: "draft" } });
    const group = await prisma.budgetGroup.create({ data: { budgetMonthId: august.id, name: "Logical Group" } });
    const augustLine = await prisma.budgetLine.create({ data: { groupId: group.id, name: lineName } });

    expect((await computeLineSpending(augustLine.id)).spentCents).toBe(3300);
  });

  it("applies the same rule to a reconciled receipt's line items (path b): their charge's date picks the month", async () => {
    const { year, earlier, later } = await makeTwoMonthsWithSameLine();
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const charge = await makeTransaction({ accountId: account.id, importBatchId: batch.id, amountCents: -8000, postedDate: inMonth(year, 6, 12) });
    const receipt = await makeReceipt({ status: "reconciled", transactionId: charge.id });
    await makeLineItem({ receiptId: receipt.id, budgetLineId: later.line.id, lineTotalCents: 2500 });

    expect((await computeLineSpending(earlier.line.id)).spentCents).toBe(2500);
    expect((await computeLineSpending(later.line.id)).spentCents).toBe(0);
  });
});

describe("computeLineSpending (§10.2)", () => {
  it("sums abs(amountCents) of plain posted transactions assigned to the line", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 10000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);

    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -1500,
      postedDate: inMonth(year, month, 5),
    });
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -2500,
      postedDate: inMonth(year, month, 10),
    });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(4000);
    expect(result.remainingCents).toBe(10000 - 4000);
  });

  it("a recouped charge only counts the difference: $511 out, $300 back -> $211 spent", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 100000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);

    const atm = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -51100,
      postedDate: inMonth(year, month, 5),
    });
    await prisma.transaction.update({ where: { id: atm.id }, data: { recoupCents: 30000 } });
    // An ordinary charge on the same line is unaffected.
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -1500,
      postedDate: inMonth(year, month, 6),
    });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(21100 + 1500);
    expect(result.remainingCents).toBe(100000 - 21100 - 1500);
  });

  it("a fully recouped charge costs the line nothing", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 10000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);

    const atm = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -51100,
      postedDate: inMonth(year, month, 5),
    });
    await prisma.transaction.update({ where: { id: atm.id }, data: { recoupCents: 51100 } });

    expect((await computeLineSpending(line.id)).spentCents).toBe(0);
  });

  it("a credit assigned to the line (refund, reversed fee) reduces spending instead of adding to it", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 10000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);

    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -5000,
      postedDate: inMonth(year, month, 5),
    });
    // A $35 reversal filed under the same line: money back.
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: 3500,
      postedDate: inMonth(year, month, 6),
    });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(1500);
    expect(result.remainingCents).toBe(10000 - 1500);
  });

  it("refunds larger than purchases leave a negative net spend rather than being floored", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 10000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);

    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: 4000,
      postedDate: inMonth(year, month, 6),
    });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(-4000);
    expect(result.remainingCents).toBe(14000);
  });

  it("a pending (not posted) transaction is excluded", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 5000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);

    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -3000,
      postedDate: inMonth(year, month, 5),
      status: "pending",
    });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(0);
    expect(result.remainingCents).toBe(5000);
  });

  it("a transaction outside the month's date range is excluded even if assigned to that line", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 5000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);

    // One day before the month starts, one day after it ends (exclusive upper bound).
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -1000,
      postedDate: inMonth(year, month - 1, 30),
    });
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -1000,
      postedDate: inMonth(year, month + 1, 1),
    });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(0);
  });

  it("a transaction reconciled to a receipt contributes ZERO to the transaction-sum, even though it carries its own budgetLineId; the receipt's line items count instead, toward each item's OWN budget line, with no double-counting and no under-counting across >=2 different lines", async () => {
    const { group, year, month } = await makeMonth();
    // The transaction's own line — should end up with spentCents=0 despite
    // having budgetLineId set on the transaction itself.
    const transactionOwnLine = await makeLine(group.id, { name: "Transaction Own Line", plannedCents: 10000 });
    // Two DIFFERENT lines the receipt's line items are assigned to.
    const groceriesLine = await makeLine(group.id, { name: "Groceries", plannedCents: 20000 });
    const bodyCareLine = await makeLine(group.id, { name: "Body Care", plannedCents: 5000 });

    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: transactionOwnLine.id,
      amountCents: -8643,
      postedDate: inMonth(year, month, 15),
    });
    const receipt = await makeReceipt({ status: "reconciled", transactionId: transaction.id });
    const groceriesItem = await makeLineItem({ receiptId: receipt.id, budgetLineId: groceriesLine.id, lineTotalCents: 6000 });
    const bodyCareItem = await makeLineItem({ receiptId: receipt.id, budgetLineId: bodyCareLine.id, lineTotalCents: 2643 });

    const [ownLineResult, groceriesResult, bodyCareResult] = await Promise.all([
      computeLineSpending(transactionOwnLine.id),
      computeLineSpending(groceriesLine.id),
      computeLineSpending(bodyCareLine.id),
    ]);

    // The reconciled transaction contributes NOTHING via its own budgetLineId.
    expect(ownLineResult.spentCents).toBe(0);
    // Each line item counts only toward its OWN assigned line.
    expect(groceriesResult.spentCents).toBe(groceriesItem.lineTotalCents);
    expect(bodyCareResult.spentCents).toBe(bodyCareItem.lineTotalCents);
    // No double-counting AND no under-counting: the total across both lines
    // equals the sum of all the receipt's line items (not the transaction
    // amount, which included a discrepancy/tip — irrelevant to this check).
    expect(groceriesResult.spentCents + bodyCareResult.spentCents).toBe(
      groceriesItem.lineTotalCents + bodyCareItem.lineTotalCents,
    );
  });

  it("a transaction with an UNRECONCILED receipt (status extracted/unmatched) is NOT excluded — still counts normally via the transaction-sum path", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 10000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -4200,
      postedDate: inMonth(year, month, 3),
    });
    // Receipt exists and is linked, but not (yet) "reconciled".
    await makeReceipt({ status: "extracted", transactionId: transaction.id });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(4200);
  });

  it("a reconciled receipt's line item is excluded when its parent transaction posted OUTSIDE the line's month range", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 10000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    // Transaction posts in the FOLLOWING month, not this one.
    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      amountCents: -3000,
      postedDate: inMonth(year, month + 1, 2),
    });
    const receipt = await makeReceipt({ status: "reconciled", transactionId: transaction.id });
    await makeLineItem({ receiptId: receipt.id, budgetLineId: line.id, lineTotalCents: 3000 });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(0);
  });

  it("remainingCents for a sinking-fund line includes sinkingBalanceCents", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, {
      plannedCents: 5000,
      isSinkingFund: true,
      sinkingBalanceCents: 3000,
    });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -2000,
      postedDate: inMonth(year, month, 5),
    });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(2000);
    expect(result.remainingCents).toBe(5000 + 3000 - 2000);
  });

  it("remainingCents for a regular (non-sinking-fund) line does NOT include sinkingBalanceCents even if the column is non-zero", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, {
      plannedCents: 5000,
      isSinkingFund: false,
      sinkingBalanceCents: 3000, // should be ignored entirely
    });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -2000,
      postedDate: inMonth(year, month, 5),
    });

    const result = await computeLineSpending(line.id);
    expect(result.remainingCents).toBe(5000 - 2000);
  });

  it("an overspent line produces a negative remainingCents", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 1000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -1500,
      postedDate: inMonth(year, month, 5),
    });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(1500);
    expect(result.remainingCents).toBe(-500);
  });
// ---- excluded one-off spending (honeymoon/move/medical) --------------

  it("an excluded transaction contributes nothing to spentCents", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 50000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    // Two identical charges, one excluded — only the included one counts.
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -12000,
      postedDate: inMonth(year, month, 4),
    });
    await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -12000,
      postedDate: inMonth(year, month, 5),
      excludedFromBudget: true,
    });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(12000);
    expect(result.remainingCents).toBe(38000);
  });

  it("excluding every transaction on a line returns it to a full remaining balance", async () => {
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 30000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    for (const day of [2, 3, 4]) {
      await makeTransaction({
        accountId: account.id,
        importBatchId: batch.id,
        budgetLineId: line.id,
        amountCents: -5000,
        postedDate: inMonth(year, month, day),
        excludedFromBudget: true,
      });
    }

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(0);
    expect(result.remainingCents).toBe(30000);
  });

  it("an excluded RECONCILED transaction also stops its receipt line items counting", async () => {
    // The trap this guards: exclusion drops the transaction from path (a),
    // but a reconciled receipt normally contributes through path (b) instead.
    // Without the parent-transaction filter on (b), the spend would appear
    // excluded and still land in the bucket.
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 20000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -9000,
      postedDate: inMonth(year, month, 6),
      excludedFromBudget: true,
    });
    const receipt = await makeReceipt({ status: "reconciled", transactionId: transaction.id });
    await makeLineItem({ receiptId: receipt.id, budgetLineId: line.id, lineTotalCents: 9000 });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(0);
    expect(result.remainingCents).toBe(20000);
  });

  it("a NON-excluded reconciled transaction still counts via its line items", async () => {
    // Control for the test above — proves the new filter narrowed only what
    // it was meant to, and did not break §10.2 precedence itself.
    const { group, year, month } = await makeMonth();
    const line = await makeLine(group.id, { plannedCents: 20000 });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const transaction = await makeTransaction({
      accountId: account.id,
      importBatchId: batch.id,
      budgetLineId: line.id,
      amountCents: -9000,
      postedDate: inMonth(year, month, 6),
    });
    const receipt = await makeReceipt({ status: "reconciled", transactionId: transaction.id });
    await makeLineItem({ receiptId: receipt.id, budgetLineId: line.id, lineTotalCents: 9000 });

    const result = await computeLineSpending(line.id);
    expect(result.spentCents).toBe(9000);
    expect(result.remainingCents).toBe(11000);
  });
});