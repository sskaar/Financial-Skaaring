/**
 * Mark a transaction as one-off spending to keep out of the budget (a wedding,
 * a move, a medical event). Sets `Transaction.excludedFromBudget`
 * (docs/DESIGN.md §10.2): the row stays, since it's a real bank record and
 * deleting it would let the next Plaid sync re-import it, but it stops counting
 * toward any line and leaves the Review Queue.
 *
 * Exclude only — there is deliberately no un-exclude here. Settings shows what
 * has been excluded (excludedTransactions.ts) and reversing is rare enough that
 * it shouldn't be one accidental tap away.
 */
import { z } from "zod";
import { prisma } from "@/server/db";

export const ExcludeTransactionInput = z.object({
  transactionId: z.string().trim().min(1),
});

export type ExcludeTransactionResult = { ok: true } | { ok: false; error: string };

export async function excludeTransaction(input: unknown): Promise<ExcludeTransactionResult> {
  const parsed = ExcludeTransactionInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Missing transaction." };

  const transaction = await prisma.transaction.findUnique({
    where: { id: parsed.data.transactionId },
    select: { id: true },
  });
  if (!transaction) return { ok: false, error: "Transaction not found." };

  await prisma.transaction.update({
    where: { id: transaction.id },
    data: { excludedFromBudget: true },
  });
  return { ok: true };
}
