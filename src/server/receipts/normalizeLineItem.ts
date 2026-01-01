/**
 * Minimal normalization for a ReceiptLineItem's `name`, used as the
 * `normalizedText` input to the categorization engine's rule/keyword
 * matching (docs/DESIGN.md §9.1 step 1, via src/server/categorization/categorize.ts).
 *
 * Deliberately much lighter than src/server/import/normalizeDescription.ts's
 * bank-description pipeline (POS/DDA/PREAUTH noise tokens, leading terminal
 * IDs, masked digits, reference codes) — none of that noise applies to a
 * grocery item name like "Bananas" or "Bounty Paper Towels". Uppercase +
 * collapse whitespace + trim is enough to make matching case/spacing
 * -insensitive.
 *
 * ReceiptLineItem has no persisted normalized-name column (docs/DESIGN.md
 * §6), so this is recomputed on demand from `name` at every call site that
 * needs it — src/server/receipts/processReceipt.ts (initial categorization)
 * and src/app/review/actions.ts (the Review Queue's "change" action, which
 * must reproduce the exact same normalizedText so
 * src/server/categorization/applyUserCorrection.ts's upserted
 * CategorizationRule pattern matches future categorize() calls). Being a
 * pure function of `name` alone (CLAUDE.md golden rule 8) guarantees both
 * call sites can never drift apart.
 */
export function normalizeLineItemName(name: string): string {
  return name.toUpperCase().replace(/\s+/g, " ").trim();
}
