/**
 * Income & the two paychecks — docs/DESIGN.md §10.3.
 *
 * Listing/editing a month's Income rows is a direct Prisma CRUD wrapper (§6's
 * Income model already carries exactly the fields the UI needs). The
 * interesting piece is `suggestIncomeMatches`: "when a Deposit/credit
 * transaction is imported that matches an expected income amount within a
 * date window, offer to mark that Income.actualCents/receivedDate. This is a
 * SUGGESTION requiring the user's one-tap confirmation, not automatic."
 *
 * Match window: ±5 days, mirroring Phase 2's own pending->posted upgrade
 * window (§7.4) for consistency with an existing, already-shipped
 * date-window choice in this codebase, rather than inventing a new number.
 *
 * §6's schema has no persisted Transaction<->Income link (Income carries no
 * transactionId, Transaction carries no incomeId) — "not yet linked to any
 * Income row" is therefore evaluated two ways, both without a schema change:
 *   1. Only Income rows with `actualCents: null` (not yet confirmed) are
 *      considered at all, so confirming a suggestion removes it from future
 *      results by construction (the acceptance criterion this phase asks
 *      for) — its Income row simply no longer matches the `actualCents: null`
 *      filter.
 *   2. A candidate transaction already "claimed" by a DIFFERENT, already-
 *      confirmed Income row in the same month (same amountCents AND the same
 *      receivedDate day) is excluded, so two Income rows that happen to share
 *      an expected amount can't both be suggested the same transaction.
 *   3. Within a single call, once a transaction has been offered as the
 *      suggestion for one unconfirmed Income row, it is removed from the
 *      candidate pool for every other unconfirmed Income row considered
 *      later in the same batch. Without this, two still-unconfirmed Income
 *      rows sharing an expected amount and overlapping date windows (e.g.
 *      two equal-amount paychecks) would each independently pick the same
 *      earliest unclaimed deposit and both get suggested it — offering the
 *      user two simultaneous "confirm received" actions for what is really
 *      one deposit, and (when a second, genuinely distinct deposit also
 *      exists in-window) leaving that second deposit unsuggested to anyone.
 */
import { z } from "zod";
import { prisma } from "@/server/db";
import { addUTCDays } from "@/server/import/dateUtils";

/**
 * Parses an HTML `<input type="date">` value ("YYYY-MM-DD") into a
 * UTC-midnight Date, matching this codebase's established UTC-day
 * convention (src/server/import/dateUtils.ts) — kept local to this module
 * since it's a UI-form concern specific to editing Income.expectedDate.
 */
export function parseIsoDateInput(raw: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid date: ${JSON.stringify(raw)}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`Invalid calendar date: ${JSON.stringify(raw)}`);
  }
  return date;
}

/**
 * Real paydays drift off the planned date (the household's 8th/22nd plan vs.
 * biweekly Fridays landing up to 6 days away), so this is wider than §7.4's
 * ±5-day pending->posted window it was first copied from. Two paychecks planned
 * 14 days apart still can't both claim one deposit (see point 3 above).
 */
export const INCOME_MATCH_WINDOW_DAYS = 7;

/**
 * Net pay is rarely the planned figure to the cent (deductions, overtime), so a
 * deposit within this percentage of the expected amount still matches. 5% keeps
 * a $2,000 paycheck apart from a $1,700 one and from one-off deposits like a
 * reimbursement. Integer math only: the band is computed in whole cents.
 */
export const INCOME_MATCH_AMOUNT_TOLERANCE_PERCENT = 5;

export async function listIncomeForMonth(budgetMonthId: string) {
  return prisma.income.findMany({
    where: { budgetMonthId },
    orderBy: { source: "asc" },
  });
}

/**
 * Creates a new Income row for a month (docs/DESIGN.md §10.3). Nothing else
 * in this codebase ever calls prisma.income.create outside a test or
 * rollForwardMonth's clone-forward step — a brand-new BudgetMonth (the
 * initial seed, or any month a household starts before ever rolling one
 * forward) has zero Income rows and no other path creates the first ones.
 */
export const CreateIncomeInput = z.object({
  budgetMonthId: z.string().trim().min(1),
  source: z.string().trim().min(1, "Income source name is required"),
  expectedCents: z.number().int("expectedCents must be an integer number of cents").positive(),
  expectedDate: z.date().nullable(),
});
export type CreateIncomeInput = z.infer<typeof CreateIncomeInput>;

export async function createIncome(input: unknown) {
  const parsed = CreateIncomeInput.parse(input);
  return prisma.income.create({
    data: {
      budgetMonthId: parsed.budgetMonthId,
      source: parsed.source,
      expectedCents: parsed.expectedCents,
      expectedDate: parsed.expectedDate,
    },
  });
}

export const UpdateIncomeExpectedInput = z.object({
  incomeId: z.string().trim().min(1),
  expectedCents: z.number().int("expectedCents must be an integer number of cents"),
  expectedDate: z.date().nullable(),
});
export type UpdateIncomeExpectedInput = z.infer<typeof UpdateIncomeExpectedInput>;

export async function updateIncomeExpected(input: unknown) {
  const parsed = UpdateIncomeExpectedInput.parse(input);
  return prisma.income.update({
    where: { id: parsed.incomeId },
    data: { expectedCents: parsed.expectedCents, expectedDate: parsed.expectedDate },
  });
}

/**
 * Record a paycheck as received WITHOUT a bank transaction: for pay that landed
 * in an account the app isn't connected to (a spouse's other bank, cash). The
 * normal route (`confirmIncomeMatch`) needs a matching transaction to point at,
 * so pay the app can't see could never be marked received at all.
 *
 * Sets the same two fields the matched route does (`actualCents`, `receivedDate`),
 * so everything downstream treats it identically — the row reads "received", and
 * `suggestIncomeMatches` stops offering it a deposit.
 */
export const RecordIncomeReceivedInput = z.object({
  incomeId: z.string().trim().min(1),
  actualCents: z.number().int("actualCents must be an integer number of cents").positive(),
  receivedDate: z.date().refine((d) => !Number.isNaN(d.getTime()), "receivedDate must be a valid date"),
});
export type RecordIncomeReceivedInput = z.infer<typeof RecordIncomeReceivedInput>;

export async function recordIncomeReceived(input: unknown) {
  const parsed = RecordIncomeReceivedInput.parse(input);
  return prisma.income.update({
    where: { id: parsed.incomeId },
    data: { actualCents: parsed.actualCents, receivedDate: parsed.receivedDate },
  });
}

/**
 * Add pay that was never in the plan — a bonus, or a third paycheck in a month
 * with three Fridays — on the day it arrived (the home page calendar's "something
 * else"). The row is `isExtra`, so roll-forward leaves it behind (it would
 * otherwise be copied into next month as an expected paycheck) and it can be
 * removed. Expected = actual: the plan simply takes it as it came.
 *
 * It must fall inside the month it is being added to: the calendar only offers
 * that month's days, and a date outside it would file the pay in the wrong
 * month's totals.
 */
export const AddExtraIncomeInput = z.object({
  budgetMonthId: z.string().trim().min(1),
  source: z.string().trim().min(1, "Give the income a name").max(80),
  actualCents: z.number().int("actualCents must be an integer number of cents").positive(),
  receivedDate: z.date().refine((d) => !Number.isNaN(d.getTime()), "receivedDate must be a valid date"),
});
export type AddExtraIncomeInput = z.infer<typeof AddExtraIncomeInput>;

export async function addExtraIncome(input: unknown) {
  const parsed = AddExtraIncomeInput.parse(input);
  const month = await prisma.budgetMonth.findUniqueOrThrow({
    where: { id: parsed.budgetMonthId },
    select: { year: true, month: true },
  });
  if (
    parsed.receivedDate.getUTCFullYear() !== month.year ||
    parsed.receivedDate.getUTCMonth() + 1 !== month.month
  ) {
    throw new Error("That date is outside this budget month.");
  }
  return prisma.income.create({
    data: {
      budgetMonthId: parsed.budgetMonthId,
      source: parsed.source,
      expectedCents: parsed.actualCents,
      expectedDate: parsed.receivedDate,
      actualCents: parsed.actualCents,
      receivedDate: parsed.receivedDate,
      isExtra: true,
    },
  });
}

/**
 * Remove an extra income row. Refuses anything that isn't `isExtra`: a planned
 * paycheck is part of the budget and has no delete here (undo its "received"
 * instead), so a stray tap can't remove it.
 */
export async function deleteExtraIncome(incomeId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = await prisma.income.findUnique({ where: { id: incomeId }, select: { isExtra: true } });
  if (!row) return { ok: false, error: "Income not found." };
  if (!row.isExtra) return { ok: false, error: "Only extra income added from the calendar can be removed." };
  await prisma.income.delete({ where: { id: incomeId } });
  return { ok: true };
}

/** Undo "received" (a mistaken entry): the row goes back to expected and can match a deposit again. */
export async function clearIncomeReceived(incomeId: string) {
  return prisma.income.update({
    where: { id: incomeId },
    data: { actualCents: null, receivedDate: null },
  });
}

export interface IncomeSummary {
  /** Sum of every source's expected amount. */
  expectedCents: number;
  /** Sum of what has actually arrived, from the sources marked received. */
  receivedCents: number;
  receivedCount: number;
  totalCount: number;
}

/**
 * Received-so-far vs expected for a month's income rows, for the home page. This
 * is a tracking figure and deliberately separate from computeMonthBalance's
 * income, which is the PLAN (expected) side of the zero-based check: the plan
 * doesn't move because a paycheck came in a little high or low.
 */
export function summarizeIncome(
  incomes: ReadonlyArray<{ expectedCents: number; actualCents: number | null }>,
): IncomeSummary {
  let expectedCents = 0;
  let receivedCents = 0;
  let receivedCount = 0;
  for (const income of incomes) {
    expectedCents += income.expectedCents;
    if (income.actualCents !== null) {
      receivedCents += income.actualCents;
      receivedCount += 1;
    }
  }
  return { expectedCents, receivedCents, receivedCount, totalCount: incomes.length };
}

export interface IncomeMatchSuggestion {
  incomeId: string;
  incomeSource: string;
  transactionId: string;
  amountCents: number;
  postedDate: Date;
  merchant: string | null;
}

/**
 * §10.3: find posted credit transactions that match an unconfirmed Income
 * row's expected amount (within INCOME_MATCH_AMOUNT_TOLERANCE_PERCENT) and fall
 * within ±INCOME_MATCH_WINDOW_DAYS of its expectedDate. Of several candidates,
 * the one closest to the expected date wins (then the closest amount).
 * Surfaced as suggestions only — never auto-applied.
 */
export async function suggestIncomeMatches(budgetMonthId: string): Promise<IncomeMatchSuggestion[]> {
  // Deterministic processing order: cuid ids are creation-ordered, so this
  // makes "which of two equal-amount incomes gets the earlier deposit"
  // stable across calls rather than depending on unspecified row order.
  const allIncomes = await prisma.income.findMany({ where: { budgetMonthId }, orderBy: { id: "asc" } });
  const unconfirmed = allIncomes.filter((income) => income.actualCents === null);
  const confirmed = allIncomes.filter((income) => income.actualCents !== null && income.receivedDate !== null);

  const suggestions: IncomeMatchSuggestion[] = [];
  // Transactions already suggested to an earlier unconfirmed Income in this
  // same batch (see point 3 in the header comment) — prevents two
  // unconfirmed incomes from both being offered the same single deposit.
  const claimedInThisBatch = new Set<string>();

  for (const income of unconfirmed) {
    // Income is a credit; an expectedCents of 0 or below has nothing
    // meaningful to match against a "positive amountCents" deposit.
    if (income.expectedDate === null || income.expectedCents <= 0) continue;

    const windowStart = addUTCDays(income.expectedDate, -INCOME_MATCH_WINDOW_DAYS);
    const windowEnd = addUTCDays(income.expectedDate, INCOME_MATCH_WINDOW_DAYS);

    const toleranceCents = Math.floor(
      (income.expectedCents * INCOME_MATCH_AMOUNT_TOLERANCE_PERCENT) / 100,
    );
    const expectedDate = income.expectedDate;
    const candidates = (
      await prisma.transaction.findMany({
        where: {
          status: "posted",
          amountCents: {
            gte: income.expectedCents - toleranceCents,
            lte: income.expectedCents + toleranceCents,
          },
          postedDate: { gte: windowStart, lte: windowEnd },
          // An excluded transaction must not be offered as an income match —
          // it has been taken out of the budget, so claiming it as a received
          // paycheck would reintroduce it on the income side.
          excludedFromBudget: false,
          // Nor can the deposit leg of a transfer between the household's own
          // accounts: savings moved to checking is not a paycheck, and a $2,000
          // transfer sits right on a $2,000 expected one. (NULL has to be
          // allowed explicitly: SQL's `<> 'transfer'` is false for a NULL.)
          OR: [{ categorizedBy: null }, { categorizedBy: { not: "transfer" } }],
        },
        orderBy: { postedDate: "asc" },
      })
    ).sort(
      (a, b) =>
        Math.abs(a.postedDate.getTime() - expectedDate.getTime()) -
          Math.abs(b.postedDate.getTime() - expectedDate.getTime()) ||
        Math.abs(a.amountCents - income.expectedCents) - Math.abs(b.amountCents - income.expectedCents),
    );

    const unclaimed = candidates.find(
      (candidate) =>
        !claimedInThisBatch.has(candidate.id) &&
        !confirmed.some(
          (claimedIncome) =>
            claimedIncome.actualCents === candidate.amountCents &&
            claimedIncome.receivedDate !== null &&
            claimedIncome.receivedDate.getTime() === candidate.postedDate.getTime(),
        ),
    );

    if (unclaimed) {
      claimedInThisBatch.add(unclaimed.id);
      suggestions.push({
        incomeId: income.id,
        incomeSource: income.source,
        transactionId: unclaimed.id,
        amountCents: unclaimed.amountCents,
        postedDate: unclaimed.postedDate,
        merchant: unclaimed.merchant,
      });
    }
  }

  return suggestions;
}

/**
 * One-tap confirm (§10.3: "requiring the user's one-tap confirmation, not
 * automatic") — sets Income.actualCents/receivedDate from the matched
 * transaction. Does not itself re-validate the amount/date window: the
 * suggestion was already computed by `suggestIncomeMatches`, and a human
 * tapping "confirm" on a specific suggestion is the explicit user action
 * §10.3 requires.
 */
export async function confirmIncomeMatch(incomeId: string, transactionId: string): Promise<void> {
  const transaction = await prisma.transaction.findUniqueOrThrow({ where: { id: transactionId } });
  await prisma.income.update({
    where: { id: incomeId },
    data: { actualCents: transaction.amountCents, receivedDate: transaction.postedDate },
  });
}
