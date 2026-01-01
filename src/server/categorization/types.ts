/**
 * Shared types for the categorization engine (docs/DESIGN.md §9). Kept in
 * their own module (rather than living inside categorize.ts) so
 * applyUserCorrection.ts and categorize.ts can both depend on them without
 * an awkward cross-import.
 */

/**
 * A categorizable item, per the glossary (§2): "a Transaction with no
 * receipt, or a ReceiptLineItem." Modeled as a small discriminated union so
 * categorize.ts and applyUserCorrection.ts work for both target kinds today
 * — Phase 4 can reuse them for ReceiptLineItem without any code changes here,
 * even though no ReceiptLineItem rows exist until then.
 *
 * `normalizedText` is the text categorization decisions are matched against:
 * a Transaction's already-computed `normalizedDesc` (§7.2), or (Phase 4) a
 * simply-normalized ReceiptLineItem name.
 */
export type CategorizeTarget =
  | { kind: "transaction"; id: string; normalizedText: string }
  | { kind: "line_item"; id: string; normalizedText: string };

/**
 * The category a user explicitly picked (Review Queue "change" action, or
 * any future manual categorization UI) — the two-level union from §6/§9:
 * either a fine-grained ItemCategory (which carries its own BudgetLine), or
 * a BudgetLine directly, for items with no applicable fine category (Rent,
 * Electric, a subscription, a sinking fund, ...).
 */
export type ChosenCategory =
  | { type: "item_category"; itemCategoryId: string }
  | { type: "budget_line"; budgetLineId: string };
