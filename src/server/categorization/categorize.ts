/**
 * The categorization decision order — docs/DESIGN.md §9.1, steps 1-4,
 * implemented step-for-step:
 *   1. Rule lookup (ruleMatch.ts).
 *   2. History match (historyMatch.ts) — transactions only, see its header.
 *   3. AI fallback (src/server/ai/adapter.ts), confidence clamped to
 *      AI_CONFIDENCE_CEILING so AI-only guesses always rank below
 *      rules/history in the Review Queue sort.
 *   4. Persist the decision; `reviewed = confidence >= REVIEW_THRESHOLD`.
 *
 * Works generically over both a Transaction and a (future) ReceiptLineItem
 * via the `CategorizeTarget` discriminated union (see types.ts) — the
 * glossary (§2) defines categorization over "a Transaction with no receipt,
 * or a ReceiptLineItem" and §11.1 says the AI adapter's valid-choice set is
 * identical either way, so Phase 4 can call this unchanged once
 * ReceiptLineItem rows exist.
 *
 * Rule lookup and history match are pure DB queries — deterministic given
 * the same DB state (CLAUDE.md golden rule 8). Only the AI fallback is
 * inherently non-deterministic (an external network call); it is isolated
 * behind the injectable `AiAdapter` parameter so it's the ONLY
 * non-deterministic piece, and so tests can substitute a fake adapter and
 * never hit the real Anthropic API.
 */
import { prisma } from "@/server/db";
import { realAiAdapter, buildValidCategoryChoices, type AiAdapter } from "@/server/ai/adapter";
import { findRuleMatch } from "./ruleMatch";
import { findTransactionHistoryMatch } from "./historyMatch";
import { AI_CONFIDENCE_CEILING, REVIEW_THRESHOLD } from "./constants";
import type { CategorizeTarget } from "./types";

export type { CategorizeTarget } from "./types";

export interface CategorizeOutcome {
  itemCategoryId: string | null;
  /** Null only when genuinely uncategorized (AI declined/failed/said "uncategorized" — §9.4's "novel merchant" case with no category at all). */
  budgetLineId: string | null;
  confidence: number;
  /**
   * DESIGN.md §6 documents categorizedBy as "rule" | "history" | "ai" |
   * "user" — "history" was added as a 4th value (see docs/DESIGN.md §9.1
   * step 2 and §6) specifically because a history match ("sort it like last
   * time") involves no CategorizationRule at all, so tagging it "rule" would
   * misrepresent its provenance, and tagging it "ai" would wrongly trip the
   * Review Queue's novel-merchant flag (src/app/review/page.tsx keys off
   * categorizedBy === "ai" — a history match is never a novel merchant,
   * since a prior item already established this categorization).
   */
  categorizedBy: "rule" | "history" | "ai";
  reviewed: boolean;
}

/**
 * Runs the §9.1 decision order for one item and persists the result on it.
 * `aiAdapter` defaults to the real Anthropic-backed adapter but is
 * injectable so tests never make a real network call.
 */
export async function categorize(
  target: CategorizeTarget,
  aiAdapter: AiAdapter = realAiAdapter,
): Promise<CategorizeOutcome> {
  // Step 1: rule lookup.
  const ruleMatch = await findRuleMatch(target.normalizedText);
  if (ruleMatch) {
    return persist(target, {
      itemCategoryId: ruleMatch.itemCategoryId,
      budgetLineId: ruleMatch.budgetLineId,
      confidence: ruleMatch.confidence,
      categorizedBy: "rule",
    });
  }

  // Step 2: history match (transactions only — see historyMatch.ts header).
  if (target.kind === "transaction") {
    const historyMatch = await findTransactionHistoryMatch(target.normalizedText);
    if (historyMatch) {
      return persist(target, {
        itemCategoryId: historyMatch.itemCategoryId,
        budgetLineId: historyMatch.budgetLineId,
        confidence: historyMatch.confidence,
        categorizedBy: "history",
      });
    }
  }

  // Step 3: AI fallback. Only the item's own text + the current valid
  // choices are sent — never the whole transaction history or budget
  // (§11.1/§11.2 privacy rule).
  const validChoices = await buildValidCategoryChoices();
  const aiResult = await aiAdapter.categorizeItem({
    itemText: target.normalizedText,
    validChoices,
  });
  // Never trust the AI's own confidence number: clamp into [0, ceiling]
  // regardless of what the adapter returned (defends against a fake test
  // adapter — or a misbehaving real one — claiming e.g. 0.99).
  const clampedConfidence = Math.min(Math.max(aiResult.confidence, 0), AI_CONFIDENCE_CEILING);

  return persist(target, {
    itemCategoryId: aiResult.itemCategoryId,
    budgetLineId: aiResult.budgetLineId,
    confidence: clampedConfidence,
    categorizedBy: "ai",
  });
}

async function persist(
  target: CategorizeTarget,
  decision: {
    itemCategoryId: string | null;
    budgetLineId: string | null;
    confidence: number;
    categorizedBy: "rule" | "history" | "ai";
  },
): Promise<CategorizeOutcome> {
  // Step 4: persist + reviewed flag. An item with no budgetLineId at all
  // (AI genuinely couldn't place it) always needs review regardless of the
  // number attached to it.
  const reviewed = decision.budgetLineId !== null && decision.confidence >= REVIEW_THRESHOLD;
  const data = {
    itemCategoryId: decision.itemCategoryId,
    budgetLineId: decision.budgetLineId,
    confidence: decision.confidence,
    categorizedBy: decision.categorizedBy,
    reviewed,
  };

  if (target.kind === "transaction") {
    await prisma.transaction.update({ where: { id: target.id }, data });
  } else {
    await prisma.receiptLineItem.update({ where: { id: target.id }, data });
  }

  return { ...decision, reviewed };
}
