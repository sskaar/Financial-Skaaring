/**
 * Named confidence constants for the categorization engine (docs/DESIGN.md
 * §9.1). Centralized here so the decision order's numbers are defined once
 * and the sort/threshold logic elsewhere never hardcodes a magic number.
 */

/** §9.1 step 4: below this, an item is queued in the Review Queue (reviewed=false). */
export const REVIEW_THRESHOLD = 0.85;

/** §9.1 step 1: exact merchant match against a CategorizationRule. */
export const CONFIDENCE_MERCHANT_EXACT = 0.98;

/** §9.1 step 1: merchant_contains / keyword match against a CategorizationRule. */
export const CONFIDENCE_MERCHANT_CONTAINS = 0.9;

/** §9.1 step 2: "sort it like last time" — reusing a prior item's categorization. */
export const CONFIDENCE_HISTORY = 0.85;

/**
 * §9.1 step 3: AI confidence is clamped to this ceiling so AI-only guesses
 * always rank below rules/history in the Review Queue's lowest-confidence-first
 * sort, no matter how confident the model claims to be.
 */
export const AI_CONFIDENCE_CEILING = 0.8;
