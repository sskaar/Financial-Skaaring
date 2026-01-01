"use server";

/**
 * Thin Server Action wrappers around src/server/budget/ (CLAUDE.md's "each
 * module = pure, unit-tested functions + a thin route/action wrapper"
 * convention). No budget-math business logic lives here.
 */
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { prisma } from "@/server/db";
import { categorizeNewTransactions } from "@/server/categorization/categorizeNewTransactions";
import { syncPlaidItem } from "@/server/plaid/syncTransactions";
import { parseDollarsToCents, updatePlannedCents } from "@/server/budget/plannedAmount";
import { confirmMonth } from "@/server/budget/confirmMonth";
import { rollForwardMonth, DuplicateBudgetMonthError } from "@/server/budget/rollForwardMonth";
import {
  addExtraIncome,
  clearIncomeReceived,
  confirmIncomeMatch,
  createIncome,
  deleteExtraIncome,
  parseIsoDateInput,
  recordIncomeReceived,
  updateIncomeExpected,
} from "@/server/budget/income";

/** Inline per-line "edit planned amount" form -> BudgetLine.plannedCents (§10.5). */
export async function updatePlannedCentsAction(formData: FormData): Promise<void> {
  const budgetLineId = formData.get("budgetLineId");
  const plannedDollars = formData.get("plannedDollars");
  if (typeof budgetLineId !== "string" || budgetLineId.length === 0) return;
  if (typeof plannedDollars !== "string" || plannedDollars.length === 0) return;

  const plannedCents = parseDollarsToCents(plannedDollars);
  await updatePlannedCents({ budgetLineId, plannedCents });
  revalidatePath("/");
  revalidatePath("/budget");
  revalidatePath("/funds");
}

/** "Confirm month" action (§10.1) — never blocked by an unbalanced budget. */
export async function confirmMonthAction(formData: FormData): Promise<void> {
  const budgetMonthId = formData.get("budgetMonthId");
  if (typeof budgetMonthId !== "string" || budgetMonthId.length === 0) return;
  await confirmMonth(budgetMonthId);
  revalidatePath("/");
}

export interface RollForwardActionState {
  error?: string;
  success?: boolean;
}

/**
 * "Start next month" action (§10.1 rollForwardMonth). Uses useActionState
 * (see RollForwardForm.tsx) so the duplicate-month guard's clear error
 * message (rollForwardMonth.ts's DuplicateBudgetMonthError) actually reaches
 * the UI, rather than an uncaught exception.
 */
export async function rollForwardMonthAction(
  _prevState: RollForwardActionState,
  formData: FormData,
): Promise<RollForwardActionState> {
  const sourceBudgetMonthId = formData.get("sourceBudgetMonthId");
  if (typeof sourceBudgetMonthId !== "string" || sourceBudgetMonthId.length === 0) {
    return { error: "Missing source month." };
  }

  try {
    await rollForwardMonth(sourceBudgetMonthId);
  } catch (err) {
    if (err instanceof DuplicateBudgetMonthError) {
      return { error: err.message };
    }
    return { error: err instanceof Error ? err.message : "Failed to start next month." };
  }
  revalidatePath("/");
  return { success: true };
}

/** "Add income source" form (§10.3) — creates the first Income row(s) for a month. */
export async function createIncomeAction(formData: FormData): Promise<void> {
  const budgetMonthId = formData.get("budgetMonthId");
  const source = formData.get("source");
  const expectedDollars = formData.get("expectedDollars");
  const expectedDateRaw = formData.get("expectedDate");
  if (typeof budgetMonthId !== "string" || budgetMonthId.length === 0) return;
  if (typeof source !== "string" || source.trim().length === 0) return;
  if (typeof expectedDollars !== "string" || expectedDollars.length === 0) return;

  const expectedCents = parseDollarsToCents(expectedDollars);
  const expectedDate =
    typeof expectedDateRaw === "string" && expectedDateRaw.length > 0
      ? parseIsoDateInput(expectedDateRaw)
      : null;

  await createIncome({ budgetMonthId, source, expectedCents, expectedDate });
  revalidatePath("/");
}

/** Inline per-income "edit expected amount/date" form (§10.3). */
export async function updateIncomeExpectedAction(formData: FormData): Promise<void> {
  const incomeId = formData.get("incomeId");
  const expectedDollars = formData.get("expectedDollars");
  const expectedDateRaw = formData.get("expectedDate");
  if (typeof incomeId !== "string" || incomeId.length === 0) return;
  if (typeof expectedDollars !== "string" || expectedDollars.length === 0) return;

  const expectedCents = parseDollarsToCents(expectedDollars);
  const expectedDate =
    typeof expectedDateRaw === "string" && expectedDateRaw.length > 0
      ? parseIsoDateInput(expectedDateRaw)
      : null;

  await updateIncomeExpected({ incomeId, expectedCents, expectedDate });
  revalidatePath("/");
}

/**
 * "Mark received" for pay with no bank transaction the app can see (§10.3):
 * the household enters what arrived and when. Parsed with the same exact
 * dollars-to-cents parser as every other money field.
 */
export async function recordIncomeReceivedAction(formData: FormData): Promise<void> {
  const incomeId = formData.get("incomeId");
  const receivedDollars = formData.get("receivedDollars");
  const receivedDateRaw = formData.get("receivedDate");
  if (typeof incomeId !== "string" || incomeId.length === 0) return;
  if (typeof receivedDollars !== "string" || receivedDollars.trim().length === 0) return;
  if (typeof receivedDateRaw !== "string" || receivedDateRaw.length === 0) return;

  await recordIncomeReceived({
    incomeId,
    actualCents: parseDollarsToCents(receivedDollars),
    receivedDate: parseIsoDateInput(receivedDateRaw),
  });
  revalidatePath("/");
  revalidatePath("/budget");
}

/**
 * Add pay that wasn't in the plan (bonus, third paycheck) on a calendar day.
 * Returns a message instead of throwing so the calendar can show a bad entry
 * (a blank name, a date outside the month) beside the form.
 */
export async function addExtraIncomeAction(
  _prev: { error?: string },
  formData: FormData,
): Promise<{ error?: string }> {
  const budgetMonthId = formData.get("budgetMonthId");
  const source = formData.get("source");
  const dollars = formData.get("receivedDollars");
  const dateRaw = formData.get("receivedDate");
  if (
    typeof budgetMonthId !== "string" ||
    typeof source !== "string" ||
    typeof dollars !== "string" ||
    typeof dateRaw !== "string"
  ) {
    return { error: "Fill in the name, amount and date." };
  }

  try {
    await addExtraIncome({
      budgetMonthId,
      source,
      actualCents: parseDollarsToCents(dollars),
      receivedDate: parseIsoDateInput(dateRaw),
    });
  } catch (err) {
    if (err instanceof ZodError) return { error: err.issues[0]?.message ?? "Check the name, amount and date." };
    return { error: err instanceof Error ? err.message : "Could not add that income." };
  }
  revalidatePath("/");
  revalidatePath("/budget");
  return {};
}

/** Remove an extra income row added from the calendar (planned paychecks can't be removed). */
export async function deleteExtraIncomeAction(formData: FormData): Promise<void> {
  const incomeId = formData.get("incomeId");
  if (typeof incomeId !== "string" || incomeId.length === 0) return;

  await deleteExtraIncome(incomeId);
  revalidatePath("/");
  revalidatePath("/budget");
}

/** Undo a "received" entry — back to expected. */
export async function clearIncomeReceivedAction(formData: FormData): Promise<void> {
  const incomeId = formData.get("incomeId");
  if (typeof incomeId !== "string" || incomeId.length === 0) return;

  await clearIncomeReceived(incomeId);
  revalidatePath("/");
  revalidatePath("/budget");
}

/** One-tap "confirm" for a suggested income match (§10.3) — never automatic. */
export async function confirmIncomeMatchAction(formData: FormData): Promise<void> {
  const incomeId = formData.get("incomeId");
  const transactionId = formData.get("transactionId");
  if (typeof incomeId !== "string" || incomeId.length === 0) return;
  if (typeof transactionId !== "string" || transactionId.length === 0) return;

  await confirmIncomeMatch(incomeId, transactionId);
  revalidatePath("/");
}

export type RefreshResult =
  | { ok: true; inserted: number; itemsSynced: number }
  | { ok: false; error: string };

/**
 * Dashboard refresh: pull new transactions from every connected bank, then
 * categorize whatever arrived (docs/DESIGN.md §7.6 -> §9.1).
 *
 * Distinct from settings' `syncPlaidNowAction`, which syncs ONE named item and
 * redirects to /settings. This one syncs them all and returns a result the
 * dashboard's refresh control can report inline, because it is invoked from a
 * client component that keeps its own spinner state — a redirect mid-flight
 * would tear that down.
 *
 * One item failing must not abandon the others: each is caught individually so
 * a single expired bank login still lets the rest refresh, and the household
 * gets told which one needs attention.
 */
export async function refreshAllAccountsAction(): Promise<RefreshResult> {
  const items = await prisma.plaidItem.findMany({ select: { id: true, institutionName: true } });
  if (items.length === 0) {
    return { ok: false, error: "No bank connected yet." };
  }

  let inserted = 0;
  let itemsSynced = 0;
  const failures: string[] = [];
  const newTransactionIds: string[] = [];

  for (const item of items) {
    try {
      const result = await syncPlaidItem(item.id);
      inserted += result.inserted;
      // Categorize exactly the rows this sync created — passing the ids the
      // sync itself reports, rather than re-querying for "uncategorized",
      // which would also sweep up anything the household deliberately left
      // uncategorized earlier.
      newTransactionIds.push(...result.insertedTransactionIds);
      itemsSynced += 1;
    } catch (err) {
      console.error(`[dashboard:refresh] sync failed for item ${item.id}:`, err);
      failures.push(item.institutionName ?? "a bank");
    }
  }

  // Categorize only what actually arrived — no new rows means no AI calls.
  if (newTransactionIds.length > 0) {
    try {
      await categorizeNewTransactions(newTransactionIds);
    } catch (err) {
      // The transactions ARE saved at this point; failing to categorize them
      // leaves them in the Review Queue, which is a recoverable state, not a
      // failed refresh.
      console.error("[dashboard:refresh] categorization failed after sync:", err);
    }
  }

  revalidatePath("/");
  revalidatePath("/review");
  revalidatePath("/budget");
  revalidatePath("/settings");

  if (failures.length > 0 && itemsSynced === 0) {
    return { ok: false, error: `Couldn't reach ${failures.join(", ")}.` };
  }
  if (failures.length > 0) {
    return { ok: false, error: `Synced, but ${failures.join(", ")} failed.` };
  }
  return { ok: true, inserted, itemsSynced };
}
