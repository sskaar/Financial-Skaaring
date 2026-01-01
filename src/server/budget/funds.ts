/**
 * Funds (docs/DESIGN.md §10.x) — icon-based mid-term savings goals, built on
 * top of the existing BudgetLine.isSinkingFund/sinkingBalanceCents mechanism
 * (Christmas/Vacation already used it) rather than a parallel data model. A
 * Fund is just a BudgetLine with isSinkingFund=true plus an icon + optional
 * targetCents.
 *
 * The Savings Pool (§10.x) is the one household-wide `isSavingsPool: true`
 * BudgetLine per month that regular (non-fund) lines' monthly leftover sweeps
 * into automatically (see rollForwardMonth.ts) — the household then manually
 * directs pooled money into whichever fund(s) they choose via
 * allocateFromPool, which is why it's bounded by the pool's *current* balance
 * (unlike the automatic sweep, a manual transfer should never be able to
 * overdraw what's actually sitting there).
 */
import { z } from "zod";
import { prisma } from "@/server/db";
import { deleteFundImage } from "./fundImages";
import { fundIconKeySchema } from "./fundIcons";

const SAVINGS_GROUP_NAME = "Savings/Sinking";
const SAVINGS_POOL_LINE_NAME = "Savings Pool";

/** Manual find-then-create (no unique constraint to upsert against — same pattern as applyUserCorrection.ts's upsertRule). */
export async function findOrCreateSavingsGroup(budgetMonthId: string) {
  const existing = await prisma.budgetGroup.findFirst({
    where: { budgetMonthId, name: SAVINGS_GROUP_NAME },
  });
  if (existing) return existing;

  const maxSortOrder = await prisma.budgetGroup.aggregate({
    where: { budgetMonthId },
    _max: { sortOrder: true },
  });
  return prisma.budgetGroup.create({
    data: {
      budgetMonthId,
      name: SAVINGS_GROUP_NAME,
      sortOrder: (maxSortOrder._max.sortOrder ?? 0) + 1,
    },
  });
}

/** Find-or-create the single Savings Pool line for a month, self-initializing the first time a household creates a Fund. */
export async function findOrCreateSavingsPool(budgetMonthId: string) {
  const group = await findOrCreateSavingsGroup(budgetMonthId);

  const existing = await prisma.budgetLine.findFirst({
    where: { groupId: group.id, isSavingsPool: true },
  });
  if (existing) return existing;

  return prisma.budgetLine.create({
    data: {
      groupId: group.id,
      name: SAVINGS_POOL_LINE_NAME,
      plannedCents: 0,
      isSinkingFund: true,
      isSavingsPool: true,
      sinkingBalanceCents: 0,
    },
  });
}

export const CreateFundInput = z.object({
  budgetMonthId: z.string().trim().min(1),
  name: z.string().trim().min(1, "Name is required").max(60),
  icon: fundIconKeySchema,
  targetCents: z.number().int("targetCents must be an integer number of cents").positive(),
  monthlyContributionCents: z.number().int("monthlyContributionCents must be an integer number of cents").min(0),
  /** Optional custom photo. `icon` stays required regardless — it's the
   *  fallback if the image is ever removed later. */
  imagePath: z.string().trim().min(1).optional(),
});
export type CreateFundInput = z.infer<typeof CreateFundInput>;

export async function createFund(input: unknown) {
  const parsed = CreateFundInput.parse(input);
  const group = await findOrCreateSavingsGroup(parsed.budgetMonthId);
  // Ensures the pool exists as soon as the household's first Fund does, so
  // it's ready to receive swept leftover savings at the very next roll-forward.
  await findOrCreateSavingsPool(parsed.budgetMonthId);

  const maxSortOrder = await prisma.budgetLine.aggregate({
    where: { groupId: group.id },
    _max: { sortOrder: true },
  });

  return prisma.budgetLine.create({
    data: {
      groupId: group.id,
      name: parsed.name,
      plannedCents: parsed.monthlyContributionCents,
      isSinkingFund: true,
      isSavingsPool: false,
      sinkingBalanceCents: 0,
      icon: parsed.icon,
      imagePath: parsed.imagePath ?? null,
      targetCents: parsed.targetCents,
      sortOrder: (maxSortOrder._max.sortOrder ?? 0) + 1,
    },
  });
}

export const UpdateFundInput = z.object({
  budgetLineId: z.string().trim().min(1),
  name: z.string().trim().min(1, "Name is required").max(60).optional(),
  icon: fundIconKeySchema.optional(),
  targetCents: z.number().int("targetCents must be an integer number of cents").positive().optional(),
  /**
   * A newly-saved image filename to attach, or `null` to drop the custom
   * image and fall back to the fund's `icon`. Omitted entirely = leave the
   * current image alone, which is what an ordinary name/goal edit does.
   *
   * `.nullable().optional()` rather than plain `.optional()` is the whole
   * point: Zod's `optional` cannot express "explicitly set this back to
   * null", and without that distinction there'd be no way to remove a photo.
   */
  imagePath: z.string().trim().min(1).nullable().optional(),
});
export type UpdateFundInput = z.infer<typeof UpdateFundInput>;

/**
 * Partial edit — also how a pre-existing icon-less/goal-less sinking fund
 * (Christmas, Vacation) gets its first icon+target.
 *
 * When `imagePath` changes, the PREVIOUS file is deleted from disk after the
 * row is updated. Ordering matters: if the delete ran first and the update
 * then failed, the row would point at a file that no longer exists and the
 * fund would render a broken image. Doing it after means the worst case is a
 * harmless orphaned file, never a broken row.
 */
export async function updateFund(input: unknown) {
  const { budgetLineId, ...rest } = UpdateFundInput.parse(input);

  const previous =
    rest.imagePath !== undefined
      ? await prisma.budgetLine.findUnique({
          where: { id: budgetLineId },
          select: { imagePath: true },
        })
      : null;

  const updated = await prisma.budgetLine.update({
    where: { id: budgetLineId },
    data: rest,
  });

  const staleImage = previous?.imagePath;
  if (staleImage && staleImage !== updated.imagePath) {
    // Best-effort cleanup: the fund is already correct in the DB, so a failure
    // to remove the old file must not surface as a failed save.
    await deleteFundImage(staleImage).catch((err) => {
      console.error(`[funds] failed to delete replaced fund image ${staleImage}:`, err);
    });
  }

  return updated;
}

/** Real Funds only — excludes the Savings Pool line itself. */
export async function listFunds(budgetMonthId: string) {
  return prisma.budgetLine.findMany({
    where: {
      isSinkingFund: true,
      isSavingsPool: false,
      group: { budgetMonthId },
    },
    orderBy: { sortOrder: "asc" },
  });
}

/** The Savings Pool line for a month, or null if the household hasn't created a Fund yet (nothing to initialize it). */
export async function getSavingsPool(budgetMonthId: string) {
  return prisma.budgetLine.findFirst({
    where: { isSavingsPool: true, group: { budgetMonthId } },
  });
}

export const AllocateFromPoolInput = z.object({
  poolLineId: z.string().trim().min(1),
  fundLineId: z.string().trim().min(1),
  amountCents: z.number().int("amountCents must be an integer number of cents").positive(),
});
export type AllocateFromPoolInput = z.infer<typeof AllocateFromPoolInput>;

export class InsufficientPoolBalanceError extends Error {}

/** Manual transfer, bounded by the pool's current balance — see this module's header for why that differs from the automatic sweep. */
export async function allocateFromPool(input: unknown) {
  const parsed = AllocateFromPoolInput.parse(input);

  return prisma.$transaction(async (tx) => {
    const pool = await tx.budgetLine.findUniqueOrThrow({ where: { id: parsed.poolLineId } });
    if (parsed.amountCents > pool.sinkingBalanceCents) {
      throw new InsufficientPoolBalanceError(
        `Cannot move ${parsed.amountCents} cents — the pool only has ${pool.sinkingBalanceCents}.`,
      );
    }

    await tx.budgetLine.update({
      where: { id: parsed.poolLineId },
      data: { sinkingBalanceCents: { decrement: parsed.amountCents } },
    });
    return tx.budgetLine.update({
      where: { id: parsed.fundLineId },
      data: { sinkingBalanceCents: { increment: parsed.amountCents } },
    });
  });
}
