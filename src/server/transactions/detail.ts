/**
 * One transaction in full, and the edits the Transactions detail sheet offers (docs/DESIGN.md §10.12).
 * Recoup and "counts toward" reuse their own modules (recoup.ts, countsTowardMonth.ts); category
 * changes reuse applyUserCorrection (§9.2). What lives here is only what had no home yet: the note,
 * putting an excluded charge back, and assembling the sheet's data.
 */
import { z } from "zod";
import { prisma } from "@/server/db";
import { defaultWatchPattern, findCoveringWatch, listWatches } from "@/server/budget/chargeWatch";
import { countsTowardOptions, selectedCountsTowardValue, type CountsTowardOption } from "@/server/budget/countsTowardOptions";
import { applyUserCorrection } from "@/server/categorization/applyUserCorrection";
import { parseCategoryChoiceKey } from "@/server/categorization/groupedCategoryOptions";
import { toRow } from "./list";
import type { TransactionRow } from "./rows";

export interface TransactionDetail extends TransactionRow {
  receiptStatus: string | null;
  lineItems: { id: string; name: string; totalCents: number; categoryLabel: string | null }[];
  /** Recoup is only offered for a charge not already split by a reconciled receipt (recoup.ts). */
  canRecoup: boolean;
  /** "Alert if charged again" is only for charges, never deposits (§10.7). */
  canWatch: boolean;
  watchId: string | null;
  watchPattern: string;
  countsTowardChoices: CountsTowardOption[];
  /** "" = the month it posted. */
  countsTowardValue: string;
}

export type DetailResult = { ok: true; detail: TransactionDetail } | { ok: false; error: string };

export async function getTransactionDetail(id: string): Promise<TransactionDetail | null> {
  const t = await prisma.transaction.findUnique({
    where: { id },
    include: {
      account: { select: { name: true } },
      itemCategory: { select: { name: true } },
      budgetLine: { select: { name: true, group: { select: { name: true } } } },
      receipt: {
        select: {
          id: true,
          status: true,
          lineItems: {
            select: {
              id: true,
              name: true,
              lineTotalCents: true,
              itemCategory: { select: { name: true } },
              budgetLine: { select: { name: true } },
            },
          },
        },
      },
    },
  });
  if (!t) return null;

  const watches = await listWatches();
  const covering = findCoveringWatch(watches, t.normalizedDesc);

  return {
    ...toRow(t),
    receiptStatus: t.receipt?.status ?? null,
    lineItems: (t.receipt?.lineItems ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      totalCents: item.lineTotalCents,
      categoryLabel: item.budgetLine
        ? item.itemCategory
          ? `${item.budgetLine.name} · ${item.itemCategory.name}`
          : item.budgetLine.name
        : null,
    })),
    canRecoup: t.amountCents < 0 && t.receipt?.status !== "reconciled",
    canWatch: t.amountCents < 0,
    watchId: covering?.id ?? null,
    watchPattern: covering?.pattern ?? defaultWatchPattern(t),
    countsTowardChoices: countsTowardOptions(t.postedDate, t.countsTowardMonth),
    countsTowardValue: selectedCountsTowardValue(t.countsTowardMonth),
  };
}

async function refreshed(id: string): Promise<DetailResult> {
  const detail = await getTransactionDetail(id);
  return detail ? { ok: true, detail } : { ok: false, error: "Transaction not found." };
}

const NoteInput = z.object({
  id: z.string().trim().min(1),
  note: z.string().trim().max(500, "Keep the note under 500 characters."),
});

/** Saves the note; an empty note clears it. */
export async function setTransactionNote(input: unknown): Promise<DetailResult> {
  const parsed = NoteInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That note isn't valid." };
  const { id, note } = parsed.data;
  const found = await prisma.transaction.updateMany({ where: { id }, data: { note: note === "" ? null : note } });
  if (found.count === 0) return { ok: false, error: "Transaction not found." };
  return refreshed(id);
}

const ExcludedInput = z.object({ id: z.string().trim().min(1), excluded: z.boolean() });

/**
 * Keeps a charge out of the budget, or puts it back. The row never goes away either way (a real
 * bank record; deleting it would let the next sync re-import it, §7).
 */
export async function setTransactionExcluded(input: unknown): Promise<DetailResult> {
  const parsed = ExcludedInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That isn't valid." };
  const { id, excluded } = parsed.data;
  const found = await prisma.transaction.updateMany({ where: { id }, data: { excludedFromBudget: excluded } });
  if (found.count === 0) return { ok: false, error: "Transaction not found." };
  return refreshed(id);
}

const CategoryInput = z.object({
  id: z.string().trim().min(1),
  categoryKey: z.string().min(1),
  makeRule: z.boolean(),
});

/** Same as a correction in the Review Queue (§9.2): the category, marked reviewed, and a standing rule unless opted out. */
export async function changeTransactionCategory(input: unknown): Promise<DetailResult> {
  const parsed = CategoryInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Choose a category." };
  const { id, categoryKey, makeRule } = parsed.data;

  const category = parseCategoryChoiceKey(categoryKey);
  if (!category) return { ok: false, error: "Unrecognized category." };
  const transaction = await prisma.transaction.findUnique({ where: { id }, select: { id: true, normalizedDesc: true } });
  if (!transaction) return { ok: false, error: "Transaction not found." };

  await applyUserCorrection({
    target: { kind: "transaction", id: transaction.id, normalizedText: transaction.normalizedDesc },
    category,
    createRule: makeRule,
  });
  return refreshed(id);
}

/** Re-reads a transaction after an edit that happened elsewhere (recoup, counts-toward). */
export const refreshTransactionDetail = refreshed;
