/**
 * Learning from corrections — docs/DESIGN.md §9.2, implemented step-for-step:
 *   1. Set the item's category, confidence=1.0, categorizedBy="user", reviewed=true.
 *   2. Upsert a CategorizationRule (merchant_exact for transactions using
 *      normalizedDesc as pattern; keyword for line items using normalized
 *      name), bumping hitCount/lastUsedAt if it already exists.
 *
 * Step 3 ("optional: offer 'apply to all past/future matching items'") is
 * explicitly marked optional in the spec and is out of scope for this phase.
 *
 * CategorizationRule has no unique constraint on (matchType, pattern) — only
 * an index (§6) — so "upsert" here is a manual find-then-create/update
 * rather than `prisma.categorizationRule.upsert()` (which requires a unique
 * `where`).
 */
import { prisma } from "@/server/db";
import type { CategorizeTarget, ChosenCategory } from "./types";

export interface ApplyUserCorrectionInput {
  target: CategorizeTarget;
  category: ChosenCategory;
  /**
   * Step 2 (the rule upsert) runs by default. Pass `false` for a one-off
   * correction on a merchant that shouldn't be pinned to one category (a
   * Target or Walmart run spans groceries, clothing, household...). The item
   * itself is still categorized and marked reviewed.
   */
  createRule?: boolean;
}

export async function applyUserCorrection({
  target,
  category,
  createRule = true,
}: ApplyUserCorrectionInput): Promise<void> {
  const { itemCategoryId, budgetLineId } = await resolveCategory(category);

  const data = {
    itemCategoryId,
    budgetLineId,
    confidence: 1.0,
    categorizedBy: "user" as const,
    reviewed: true,
  };

  if (target.kind === "transaction") {
    await prisma.transaction.update({ where: { id: target.id }, data });
  } else {
    await prisma.receiptLineItem.update({ where: { id: target.id }, data });
  }

  if (createRule) {
    await upsertRule(target, itemCategoryId, budgetLineId);
  }
}

async function resolveCategory(
  category: ChosenCategory,
): Promise<{ itemCategoryId: string | null; budgetLineId: string }> {
  if (category.type === "item_category") {
    const itemCategory = await prisma.itemCategory.findUniqueOrThrow({
      where: { id: category.itemCategoryId },
    });
    return { itemCategoryId: itemCategory.id, budgetLineId: itemCategory.budgetLineId };
  }
  const budgetLine = await prisma.budgetLine.findUniqueOrThrow({
    where: { id: category.budgetLineId },
  });
  return { itemCategoryId: null, budgetLineId: budgetLine.id };
}

async function upsertRule(
  target: CategorizeTarget,
  itemCategoryId: string | null,
  budgetLineId: string,
): Promise<void> {
  const matchType = target.kind === "transaction" ? "merchant_exact" : "keyword";
  const pattern = target.normalizedText;

  const existingRule = await prisma.categorizationRule.findFirst({
    where: { matchType, pattern },
  });

  if (existingRule) {
    await prisma.categorizationRule.update({
      where: { id: existingRule.id },
      data: {
        itemCategoryId,
        budgetLineId,
        hitCount: { increment: 1 },
        lastUsedAt: new Date(),
      },
    });
  } else {
    await prisma.categorizationRule.create({
      data: {
        matchType,
        pattern,
        itemCategoryId,
        budgetLineId,
        hitCount: 1,
        lastUsedAt: new Date(),
      },
    });
  }
}
