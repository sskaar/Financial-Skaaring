import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type {
  confirmIncomeMatch as ConfirmIncomeMatchFn,
  createIncome as CreateIncomeFn,
  parseIsoDateInput as ParseIsoDateInputFn,
  suggestIncomeMatches as SuggestIncomeMatchesFn,
  updateIncomeExpected as UpdateIncomeExpectedFn,
} from "@/server/budget/income";
import { addUTCDays } from "@/server/import/dateUtils";

/**
 * docs/DESIGN.md §10.3: "when a Deposit/credit transaction is imported that
 * matches an expected income amount within a date window, offer to mark
 * that Income.actualCents/receivedDate. This is a SUGGESTION requiring the
 * user's one-tap confirmation, not automatic." The amount may differ from the
 * expected figure by up to INCOME_MATCH_AMOUNT_TOLERANCE_PERCENT (net pay is
 * rarely exact) and the date by up to INCOME_MATCH_WINDOW_DAYS.
 */

let prisma: PrismaClient;
let suggestIncomeMatches: typeof SuggestIncomeMatchesFn;
let confirmIncomeMatch: typeof ConfirmIncomeMatchFn;
let updateIncomeExpected: typeof UpdateIncomeExpectedFn;
let parseIsoDateInput: typeof ParseIsoDateInputFn;
let createIncome: typeof CreateIncomeFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ suggestIncomeMatches, confirmIncomeMatch, updateIncomeExpected, parseIsoDateInput, createIncome } =
    await import("../income"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let yearSeq = 70000;
let otherSeq = 80000;
// Distinct expectedCents/amountCents per test (like yearSeq above), so a
// leftover un-confirmed deposit from an earlier test can never become an
// accidental candidate for a later test's income row via a shared literal
// amount — suggestIncomeMatches intentionally matches transactions globally
// by exact amount + date-window (Transactions aren't month-scoped), so test
// isolation here must come from fixture uniqueness, not from the function
// under test.
let amountSeq = 210000;
function nextAmountCents(): number {
  // Each value is 20% above the last (plus an odd offset): the amount match has
  // a ±5% tolerance, so neighbouring fixtures must sit well outside each
  // other's band or one test's deposit becomes another test's candidate.
  amountSeq = Math.floor(amountSeq * 1.2) + 7;
  return amountSeq;
}

function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

async function makeMonthWithIncome(opts: { expectedCents: number; expectedDate: Date | null }) {
  yearSeq += 1;
  const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 4, status: "draft" } });
  const income = await prisma.income.create({
    data: {
      budgetMonthId: budgetMonth.id,
      source: `Paycheck ${yearSeq}`,
      expectedCents: opts.expectedCents,
      expectedDate: opts.expectedDate,
    },
  });
  return { budgetMonth, income };
}

async function makeAccount() {
  otherSeq += 1;
  return prisma.account.create({
    data: { name: `Income Test Account ${otherSeq}` },
  });
}
async function makeImportBatch(accountId: string) {
  return prisma.importBatch.create({
    data: {
      accountId,
      fileName: "income-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
}
async function makeDeposit(accountId: string, importBatchId: string, amountCents: number, postedDate: Date) {
  otherSeq += 1;
  return prisma.transaction.create({
    data: {
      accountId,
      importBatchId,
      postedDate,
      rawDescription: `Deposit ${otherSeq} ${randomToken()}`,
      normalizedDesc: `DEPOSIT ${otherSeq} ${randomToken()}`,
      amountCents,
      status: "posted",
      fingerprint: `income-fp-${otherSeq}-${randomToken()}`,
    },
  });
}

describe("createIncome (§10.3 — the only path that creates a month's first Income rows)", () => {
  it("creates an Income row with the given source/expectedCents/expectedDate", async () => {
    yearSeq += 1;
    const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 6, status: "draft" } });
    const expectedDate = new Date(Date.UTC(yearSeq, 5, 1));

    const income = await createIncome({
      budgetMonthId: budgetMonth.id,
      source: "Paycheck A",
      expectedCents: 250_000,
      expectedDate,
    });

    expect(income.budgetMonthId).toBe(budgetMonth.id);
    expect(income.source).toBe("Paycheck A");
    expect(income.expectedCents).toBe(250_000);
    expect(income.expectedDate?.getTime()).toBe(expectedDate.getTime());
    expect(income.actualCents).toBeNull();
  });

  it("allows a null expectedDate", async () => {
    yearSeq += 1;
    const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 6, status: "draft" } });

    const income = await createIncome({
      budgetMonthId: budgetMonth.id,
      source: "Paycheck B",
      expectedCents: 100_000,
      expectedDate: null,
    });

    expect(income.expectedDate).toBeNull();
  });

  it("rejects an empty source", async () => {
    yearSeq += 1;
    const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 6, status: "draft" } });
    await expect(
      createIncome({ budgetMonthId: budgetMonth.id, source: "  ", expectedCents: 1000, expectedDate: null }),
    ).rejects.toThrow();
  });

  it("rejects a non-positive expectedCents", async () => {
    yearSeq += 1;
    const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 6, status: "draft" } });
    await expect(
      createIncome({ budgetMonthId: budgetMonth.id, source: "Paycheck", expectedCents: 0, expectedDate: null }),
    ).rejects.toThrow();
    await expect(
      createIncome({ budgetMonthId: budgetMonth.id, source: "Paycheck", expectedCents: -500, expectedDate: null }),
    ).rejects.toThrow();
  });

  it("rejects a non-integer expectedCents", async () => {
    yearSeq += 1;
    const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 6, status: "draft" } });
    await expect(
      createIncome({ budgetMonthId: budgetMonth.id, source: "Paycheck", expectedCents: 100.5, expectedDate: null }),
    ).rejects.toThrow();
  });
});

describe("suggestIncomeMatches (§10.3)", () => {
  it("suggests an exact-amount, in-window posted deposit for an unconfirmed Income row", async () => {
    const expectedDate = new Date("2026-04-15T00:00:00Z");
    const amount = nextAmountCents();
    const { budgetMonth, income } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const deposit = await makeDeposit(account.id, batch.id, amount, addUTCDays(expectedDate, 2));

    const suggestions = await suggestIncomeMatches(budgetMonth.id);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({ incomeId: income.id, transactionId: deposit.id, amountCents: amount });
  });

  it("does NOT suggest a transaction outside the date window", async () => {
    const expectedDate = new Date("2026-04-15T00:00:00Z");
    const amount = nextAmountCents();
    const { budgetMonth } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    // 8 days out — one day beyond the ±7-day window.
    await makeDeposit(account.id, batch.id, amount, addUTCDays(expectedDate, 8));

    const suggestions = await suggestIncomeMatches(budgetMonth.id);
    expect(suggestions).toHaveLength(0);
  });

  it("does NOT suggest a deposit outside the amount tolerance, even within the date window", async () => {
    const expectedDate = new Date("2026-04-15T00:00:00Z");
    const amount = nextAmountCents();
    const { budgetMonth } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    // 10% short: well outside the 5% band (e.g. a reimbursement, not a paycheck).
    await makeDeposit(account.id, batch.id, Math.floor(amount * 0.9), expectedDate);

    const suggestions = await suggestIncomeMatches(budgetMonth.id);
    expect(suggestions).toHaveLength(0);
  });

  it("suggests a deposit within the amount tolerance when net pay differs from the plan, above or below", async () => {
    const expectedDate = new Date("2026-04-15T00:00:00Z");
    const amount = nextAmountCents();
    const { budgetMonth: monthUp, income: incomeUp } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    const { budgetMonth: monthDown, income: incomeDown } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    // Net pay a bit over, then a bit under, the planned figure (both inside 5%).
    const over = await makeDeposit(account.id, batch.id, amount + Math.floor(amount * 0.04), expectedDate);
    const under = await makeDeposit(account.id, batch.id, amount - Math.floor(amount * 0.04), addUTCDays(expectedDate, 1));

    // Isolate each income to its own deposit by checking suggestions reference
    // an in-band deposit; the global amount search can see both.
    const up = await suggestIncomeMatches(monthUp.id);
    const down = await suggestIncomeMatches(monthDown.id);
    expect(up).toHaveLength(1);
    expect(down).toHaveLength(1);
    expect([over.id, under.id]).toContain(up[0].transactionId);
    expect([over.id, under.id]).toContain(down[0].transactionId);
    // The suggestion reports the real deposit amount, not the plan.
    expect(up[0].amountCents).not.toBe(amount);
    void incomeUp;
    void incomeDown;
  });

  it("a deposit exactly at the tolerance edge matches; one cent past it does not", async () => {
    const expectedDate = new Date("2026-04-15T00:00:00Z");
    const amount = nextAmountCents();
    const edge = Math.floor((amount * 5) / 100);
    const { budgetMonth: atEdge } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const edgeDeposit = await makeDeposit(account.id, batch.id, amount + edge, expectedDate);
    expect((await suggestIncomeMatches(atEdge.id)).map((s) => s.transactionId)).toContain(edgeDeposit.id);

    const amount2 = nextAmountCents();
    const edge2 = Math.floor((amount2 * 5) / 100);
    const { budgetMonth: pastEdge } = await makeMonthWithIncome({ expectedCents: amount2, expectedDate });
    await makeDeposit(account.id, batch.id, amount2 + edge2 + 1, expectedDate);
    expect(await suggestIncomeMatches(pastEdge.id)).toHaveLength(0);
  });

  it("of several in-band deposits, suggests the one closest to the expected date", async () => {
    const expectedDate = new Date("2026-04-15T00:00:00Z");
    const amount = nextAmountCents();
    const { budgetMonth } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeDeposit(account.id, batch.id, amount, addUTCDays(expectedDate, -6)); // earlier but farther
    const closest = await makeDeposit(account.id, batch.id, amount, addUTCDays(expectedDate, 1));

    const suggestions = await suggestIncomeMatches(budgetMonth.id);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].transactionId).toBe(closest.id);
  });

  it("does NOT suggest a match for an Income row that already has actualCents set (confirmed)", async () => {
    const expectedDate = new Date("2026-04-15T00:00:00Z");
    const amount = nextAmountCents();
    const { budgetMonth, income } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    await prisma.income.update({
      where: { id: income.id },
      data: { actualCents: amount, receivedDate: expectedDate },
    });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    await makeDeposit(account.id, batch.id, amount, expectedDate);

    const suggestions = await suggestIncomeMatches(budgetMonth.id);
    expect(suggestions).toHaveLength(0);
  });

  it("a transaction exactly at the ±7-day boundary is still suggested", async () => {
    const expectedDate = new Date("2026-04-15T00:00:00Z");
    const amount = nextAmountCents();
    const { budgetMonth, income } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const deposit = await makeDeposit(account.id, batch.id, amount, addUTCDays(expectedDate, -7));

    const suggestions = await suggestIncomeMatches(budgetMonth.id);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].transactionId).toBe(deposit.id);
    void income;
  });

  describe("two same-amount unconfirmed Income rows in one month (§10.3 two paychecks)", () => {
    it("does NOT suggest the same single deposit to both incomes", async () => {
      yearSeq += 1;
      const amount = nextAmountCents();
      const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 6, status: "draft" } });
      const dateA = new Date("2026-06-01T00:00:00Z");
      const dateB = new Date("2026-06-03T00:00:00Z");
      const incomeA = await prisma.income.create({
        data: { budgetMonthId: budgetMonth.id, source: "Paycheck A", expectedCents: amount, expectedDate: dateA },
      });
      const incomeB = await prisma.income.create({
        data: { budgetMonthId: budgetMonth.id, source: "Paycheck B", expectedCents: amount, expectedDate: dateB },
      });
      const account = await makeAccount();
      const batch = await makeImportBatch(account.id);
      // A single deposit that falls within BOTH incomes' ±7-day windows.
      const deposit = await makeDeposit(account.id, batch.id, amount, new Date("2026-06-02T00:00:00Z"));

      const suggestions = await suggestIncomeMatches(budgetMonth.id);

      // Exactly one suggestion should reference this deposit, not two.
      const forThisDeposit = suggestions.filter((s) => s.transactionId === deposit.id);
      expect(forThisDeposit).toHaveLength(1);
      // And it must not be suggested to both incomeA and incomeB at once.
      const incomeIds = suggestions.map((s) => s.incomeId);
      expect(new Set(incomeIds).size).toBe(incomeIds.length);
      expect([incomeA.id, incomeB.id]).toContain(suggestions[0].incomeId);
    });

    it("suggests two distinct in-window deposits to the two incomes rather than double-claiming one", async () => {
      yearSeq += 1;
      const amount = nextAmountCents();
      const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 6, status: "draft" } });
      const dateA = new Date("2026-06-01T00:00:00Z");
      const dateB = new Date("2026-06-03T00:00:00Z");
      const incomeA = await prisma.income.create({
        data: { budgetMonthId: budgetMonth.id, source: "Paycheck A", expectedCents: amount, expectedDate: dateA },
      });
      const incomeB = await prisma.income.create({
        data: { budgetMonthId: budgetMonth.id, source: "Paycheck B", expectedCents: amount, expectedDate: dateB },
      });
      const account = await makeAccount();
      const batch = await makeImportBatch(account.id);
      // Two distinct deposits, both within both incomes' ±7-day windows.
      const depositEarly = await makeDeposit(account.id, batch.id, amount, new Date("2026-06-02T00:00:00Z"));
      const depositLate = await makeDeposit(account.id, batch.id, amount, new Date("2026-06-04T00:00:00Z"));

      const suggestions = await suggestIncomeMatches(budgetMonth.id);

      expect(suggestions).toHaveLength(2);
      const incomeIds = new Set(suggestions.map((s) => s.incomeId));
      expect(incomeIds).toEqual(new Set([incomeA.id, incomeB.id]));
      const transactionIds = new Set(suggestions.map((s) => s.transactionId));
      // Both deposits get used — one per income — instead of both incomes
      // colliding on the same earliest deposit and leaving the other unused.
      expect(transactionIds).toEqual(new Set([depositEarly.id, depositLate.id]));
    });
  });
});

describe("confirmIncomeMatch (§10.3 one-tap confirm)", () => {
  it("sets actualCents/receivedDate from the matched transaction, and the income no longer appears as an unconfirmed suggestion afterward", async () => {
    const expectedDate = new Date("2026-04-15T00:00:00Z");
    const amount = nextAmountCents();
    const { budgetMonth, income } = await makeMonthWithIncome({ expectedCents: amount, expectedDate });
    const account = await makeAccount();
    const batch = await makeImportBatch(account.id);
    const actualDate = addUTCDays(expectedDate, 1);
    const deposit = await makeDeposit(account.id, batch.id, amount, actualDate);

    const before = await suggestIncomeMatches(budgetMonth.id);
    expect(before).toHaveLength(1);

    await confirmIncomeMatch(income.id, deposit.id);

    const persisted = await prisma.income.findUniqueOrThrow({ where: { id: income.id } });
    expect(persisted.actualCents).toBe(amount);
    expect(persisted.receivedDate?.getTime()).toBe(actualDate.getTime());

    const after = await suggestIncomeMatches(budgetMonth.id);
    expect(after).toHaveLength(0);
  });
});

describe("updateIncomeExpected", () => {
  it("updates expectedCents and expectedDate", async () => {
    const { income } = await makeMonthWithIncome({ expectedCents: 100000, expectedDate: null });
    const newDate = new Date("2026-04-20T00:00:00Z");
    await updateIncomeExpected({ incomeId: income.id, expectedCents: 123456, expectedDate: newDate });

    const persisted = await prisma.income.findUniqueOrThrow({ where: { id: income.id } });
    expect(persisted.expectedCents).toBe(123456);
    expect(persisted.expectedDate?.getTime()).toBe(newDate.getTime());
  });

  it("rejects a non-integer expectedCents", async () => {
    const { income } = await makeMonthWithIncome({ expectedCents: 100000, expectedDate: null });
    await expect(
      updateIncomeExpected({ incomeId: income.id, expectedCents: 100.5, expectedDate: null }),
    ).rejects.toThrow();
  });
});

describe("parseIsoDateInput", () => {
  it("parses an <input type=date> value into a UTC-midnight Date", () => {
    const d = parseIsoDateInput("2026-04-15");
    expect(d.getUTCFullYear()).toBe(2026);
    expect(d.getUTCMonth()).toBe(3);
    expect(d.getUTCDate()).toBe(15);
  });

  it("rejects an invalid calendar date", () => {
    expect(() => parseIsoDateInput("2026-02-30")).toThrow();
  });

  it("rejects garbage input", () => {
    expect(() => parseIsoDateInput("not-a-date")).toThrow();
  });
});
