/**
 * Editing a BudgetLine's planned amount (docs/DESIGN.md §10.5's "editing a
 * line's planned amount" acceptance criterion). The dashboard form collects a
 * plain dollars-and-cents string (e.g. "125.5" or "125.50" — a native
 * `<input type="number" step="0.01">`'s `.value` is not guaranteed to be
 * zero-padded to 2 decimals), so `parseDollarsToCents` accepts 0, 1, or 2
 * decimal digits and converts via pure integer arithmetic — no floating-point
 * multiplication — matching src/server/import/money.ts's
 * parseMoneyToCents convention (CLAUDE.md golden rule 2: money is always
 * integer cents, never floats).
 *
 * `updatePlannedCents` then re-validates the resulting value is a
 * non-negative integer via Zod before writing it — belt-and-suspenders
 * against ever persisting a non-integer or negative plannedCents, per this
 * phase's explicit "reject/coerce a non-integer rather than silently
 * truncating" instruction. A *planned* amount is never negative in
 * zero-based budgeting (§10); reject rather than silently flipping the sign.
 */
import { z } from "zod";
import { prisma } from "@/server/db";

const DOLLARS_RE = /^(\d{1,9})(?:\.(\d{1,2}))?$/;

/** Parses a plain (no currency symbol) non-negative dollar string into integer cents. */
export function parseDollarsToCents(raw: string): number {
  const trimmed = raw.trim();
  const match = DOLLARS_RE.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid amount: ${JSON.stringify(raw)}`);
  }
  const [, wholePart, centsPartRaw] = match;
  const centsPart = (centsPartRaw ?? "").padEnd(2, "0");
  return Number(wholePart) * 100 + Number(centsPart);
}

export const UpdatePlannedCentsInput = z.object({
  budgetLineId: z.string().trim().min(1),
  plannedCents: z.number().int("plannedCents must be an integer number of cents").min(0),
});
export type UpdatePlannedCentsInput = z.infer<typeof UpdatePlannedCentsInput>;

export async function updatePlannedCents(input: unknown) {
  const parsed = UpdatePlannedCentsInput.parse(input);
  return prisma.budgetLine.update({
    where: { id: parsed.budgetLineId },
    data: { plannedCents: parsed.plannedCents },
  });
}
