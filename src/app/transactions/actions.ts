"use server";

/**
 * Thin Server Action wrappers for the Transactions screen (docs/DESIGN.md §10.12). Every edit
 * returns the refreshed transaction so the open sheet and its row update without a full reload;
 * the pages that show spending are revalidated so the dashboard and budget agree.
 */
import { revalidatePath } from "next/cache";
import { parseDollarsToCents } from "@/server/budget/plannedAmount";
import { setRecoup } from "@/server/budget/recoup";
import { setCountsTowardMonth } from "@/server/budget/countsTowardMonth";
import { parseFilters } from "@/server/transactions/filters";
import { listTransactions, type TransactionPage } from "@/server/transactions/list";
import {
  changeTransactionCategory,
  getTransactionDetail,
  refreshTransactionDetail,
  setTransactionExcluded,
  setTransactionNote,
  type DetailResult,
  type TransactionDetail,
} from "@/server/transactions/detail";
import { stopWatching, watchCharge } from "@/server/budget/chargeWatch";

function revalidateSpending(): void {
  for (const path of ["/", "/budget", "/review", "/transactions"]) revalidatePath(path);
}

async function guarded(label: string, run: () => Promise<DetailResult>): Promise<DetailResult> {
  try {
    const result = await run();
    if (result.ok) revalidateSpending();
    return result;
  } catch (err) {
    console.error(`[transactions] ${label} failed:`, err);
    return { ok: false, error: "Could not save that." };
  }
}

/** The next page for the filters in `query` (the page's own query string). */
export async function loadMoreTransactionsAction(query: string, cursor: string): Promise<TransactionPage> {
  return listTransactions(parseFilters(new URLSearchParams(query)), { cursor });
}

export async function getTransactionDetailAction(id: string): Promise<TransactionDetail | null> {
  return getTransactionDetail(id);
}

export async function saveNoteAction(id: string, note: string): Promise<DetailResult> {
  return guarded("note", () => setTransactionNote({ id, note }));
}

export async function setExcludedAction(id: string, excluded: boolean): Promise<DetailResult> {
  return guarded("exclude", () => setTransactionExcluded({ id, excluded }));
}

export async function changeCategoryAction(id: string, categoryKey: string, makeRule: boolean): Promise<DetailResult> {
  return guarded("category", () => changeTransactionCategory({ id, categoryKey, makeRule }));
}

/** `dollars` is the raw input; blank clears the recoup. */
export async function saveRecoupAction(id: string, dollars: string): Promise<DetailResult> {
  return guarded("recoup", async () => {
    let recoupCents: number;
    try {
      recoupCents = dollars.trim() === "" ? 0 : parseDollarsToCents(dollars);
    } catch {
      return { ok: false, error: "Enter the recoup as dollars, like 300 or 300.50." };
    }
    const result = await setRecoup({ transactionId: id, recoupCents });
    if (!result.ok) return result;
    return refreshTransactionDetail(id);
  });
}

/** `month` is "YYYY-MM", or "" for the month it posted. */
export async function saveCountsTowardAction(id: string, month: string): Promise<DetailResult> {
  return guarded("counts-toward", async () => {
    const result = await setCountsTowardMonth({ transactionId: id, month });
    if (!result.ok) return result;
    return refreshTransactionDetail(id);
  });
}

export async function startWatchAction(id: string, pattern: string): Promise<DetailResult> {
  return guarded("watch", async () => {
    const result = await watchCharge({ transactionId: id, pattern });
    if (!result.ok) return result;
    return refreshTransactionDetail(id);
  });
}

export async function stopWatchAction(id: string, watchId: string): Promise<DetailResult> {
  return guarded("stop-watch", async () => {
    await stopWatching(watchId);
    return refreshTransactionDetail(id);
  });
}
