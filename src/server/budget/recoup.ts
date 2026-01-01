/**
 * Setting a charge's recoup amount (docs/DESIGN.md §10.2): money from a debit
 * that came back some other way, so only the difference counts as spending.
 * Validated here, not in the UI, so every caller gets the same rules.
 *
 * Refused rather than silently clamped, because a quiet clamp would let a typo
 * ($3000 for $300) look accepted:
 *   - only a debit can be recouped (a credit is money in, not a cost);
 *   - the recoup can't exceed the charge;
 *   - a charge split by a reconciled receipt is spent through its line items
 *     (§10.2 path b), which never read recoupCents, so accepting one there
 *     would be a no-op that looks like it worked.
 */
import { z } from "zod";
import { prisma } from "@/server/db";

export const SetRecoupInput = z.object({
  transactionId: z.string().trim().min(1),
  recoupCents: z.number().int("recoupCents must be an integer number of cents").min(0),
});

export type SetRecoupResult = { ok: true } | { ok: false; error: string };

export async function setRecoup(input: unknown): Promise<SetRecoupResult> {
  const parsed = SetRecoupInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That recoup amount isn't valid." };
  const { transactionId, recoupCents } = parsed.data;

  const transaction = await prisma.transaction.findUnique({
    where: { id: transactionId },
    include: { receipt: true },
  });
  if (!transaction) return { ok: false, error: "Transaction not found." };

  if (transaction.amountCents >= 0 && recoupCents > 0) {
    return { ok: false, error: "Only a charge can be recouped, not a deposit." };
  }
  if (recoupCents > Math.abs(transaction.amountCents)) {
    return { ok: false, error: "The recoup can't be more than the charge." };
  }
  if (recoupCents > 0 && transaction.receipt?.status === "reconciled") {
    return {
      ok: false,
      error: "This charge is split by its receipt, so a recoup can't be applied to it.",
    };
  }

  await prisma.transaction.update({ where: { id: transactionId }, data: { recoupCents } });
  return { ok: true };
}
