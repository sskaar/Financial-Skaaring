/**
 * "Counts toward" month (docs/DESIGN.md §10.2): a charge normally counts in the
 * month it POSTED, but some are paid for another month. Rent goes out on the
 * 28th-30th for the NEXT month; paying Oct 28 for November means November's rent
 * is already paid, yet by date it looks like October's, so November shows $0
 * against its plan and October shows a payment it didn't owe.
 *
 * This lets a charge say which month it is FOR. It changes only which month's
 * spending the charge lands in: the bank's `postedDate` and the dedup fingerprint
 * are never touched (they have to match the bank for syncs to recognise it). The
 * Money in & out chart keeps using the real date, since it is about when money
 * actually moved.
 *
 * The month is stored as UTC midnight on the 1st, and a value equal to the month
 * the charge posted in is stored as null (the default), so "counts toward its own
 * month" has exactly one representation.
 */
import { z } from "zod";
import { prisma } from "@/server/db";

export const SetCountsTowardMonthInput = z.object({
  transactionId: z.string().trim().min(1),
  /** "YYYY-MM", or null/"" to go back to the month it posted. */
  month: z
    .string()
    // 4+ digits: real years are four, and the test suite uses synthetic five-digit
    // years (so months never collide in its shared database), like the rest of the date helpers.
    .regex(/^\d{4,6}-(0[1-9]|1[0-2])$/, "Use a month like 2026-11")
    .nullable(),
});

export type SetCountsTowardMonthResult = { ok: true; countsTowardMonth: Date | null } | { ok: false; error: string };

export async function setCountsTowardMonth(input: unknown): Promise<SetCountsTowardMonthResult> {
  const raw = (input ?? {}) as { transactionId?: unknown; month?: unknown };
  const normalized = { ...raw, month: raw.month === "" || raw.month === undefined ? null : raw.month };
  const parsed = SetCountsTowardMonthInput.safeParse(normalized);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That month isn't valid." };
  const { transactionId, month } = parsed.data;

  const transaction = await prisma.transaction.findUnique({
    where: { id: transactionId },
    select: { postedDate: true },
  });
  if (!transaction) return { ok: false, error: "Transaction not found." };

  let countsTowardMonth: Date | null = null;
  if (month !== null) {
    const [year, mm] = month.split("-").map(Number);
    const target = new Date(Date.UTC(year, mm - 1, 1));
    const postedSameMonth =
      transaction.postedDate.getUTCFullYear() === year && transaction.postedDate.getUTCMonth() === mm - 1;
    countsTowardMonth = postedSameMonth ? null : target;
  }

  await prisma.transaction.update({ where: { id: transactionId }, data: { countsTowardMonth } });
  return { ok: true, countsTowardMonth };
}
