/**
 * Rule lookup — docs/DESIGN.md §9.1 step 1.
 *
 * `merchant_exact` (transactions' normalizedDesc) always outranks
 * `merchant_contains` / `keyword` (line items' normalized name), matching
 * §9.4's acceptance criterion "Rule matches always outrank AI guesses" and
 * §9.1's decision order. On a hit, increments the rule's `hitCount` and
 * updates `lastUsedAt` (§9.1 step 1).
 */
import { prisma } from "@/server/db";
import { CONFIDENCE_MERCHANT_CONTAINS, CONFIDENCE_MERCHANT_EXACT } from "./constants";

export interface RuleMatchResult {
  itemCategoryId: string | null;
  budgetLineId: string;
  confidence: number;
  ruleId: string;
}

/**
 * Looks up a CategorizationRule for `normalizedText`, applying §9.1's
 * precedence: an exact match wins outright; otherwise the longest matching
 * `merchant_contains`/`keyword` pattern wins (deterministic tie-break on
 * pattern length, then rule id, when more than one substring pattern could
 * match). Returns `null` when no rule matches at all.
 */
export async function findRuleMatch(normalizedText: string): Promise<RuleMatchResult | null> {
  const exactMatch = await prisma.categorizationRule.findFirst({
    where: { matchType: "merchant_exact", pattern: normalizedText },
  });
  if (exactMatch) {
    const exactResult = await recordHit(
      exactMatch.id,
      exactMatch.itemCategoryId,
      exactMatch.budgetLineId,
      CONFIDENCE_MERCHANT_EXACT,
    );
    if (exactResult) {
      return exactResult;
    }
    // Malformed exact-match rule (no budgetLineId) — fall through to
    // merchant_contains/keyword instead of failing the whole lookup outright.
  }

  const containsCandidates = await prisma.categorizationRule.findMany({
    where: { matchType: { in: ["merchant_contains", "keyword"] } },
  });
  const matches = containsCandidates.filter(
    (rule) => rule.pattern.length > 0 && normalizedText.includes(rule.pattern),
  );
  if (matches.length === 0) {
    return null;
  }

  matches.sort((a, b) => b.pattern.length - a.pattern.length || a.id.localeCompare(b.id));
  const best = matches[0];
  return recordHit(best.id, best.itemCategoryId, best.budgetLineId, CONFIDENCE_MERCHANT_CONTAINS);
}

async function recordHit(
  ruleId: string,
  itemCategoryId: string | null,
  budgetLineId: string | null,
  confidence: number,
): Promise<RuleMatchResult | null> {
  if (!budgetLineId) {
    // Both itemCategoryId and budgetLineId are independently optional on
    // CategorizationRule per the §6 schema, but a rule that's actually
    // usable for categorization must resolve to *some* BudgetLine (directly,
    // or via its ItemCategory) — applyUserCorrection always sets one, so
    // this guards against a malformed/hand-inserted rule rather than a
    // reachable normal case.
    console.error(`[categorization] CategorizationRule ${ruleId} has no budgetLineId — skipping match`);
    return null;
  }
  const updated = await prisma.categorizationRule.update({
    where: { id: ruleId },
    data: { hitCount: { increment: 1 }, lastUsedAt: new Date() },
  });
  return {
    itemCategoryId: updated.itemCategoryId,
    budgetLineId,
    confidence,
    ruleId: updated.id,
  };
}
