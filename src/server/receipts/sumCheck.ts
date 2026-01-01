/**
 * Sum-mismatch check — docs/DESIGN.md §8.2/§8.3: "Sum of line items + tax +
 * tip equals the reconciled transaction amount within tolerance; mismatches
 * beyond tolerance are flagged, not silently accepted."
 *
 * Deliberately a pure, computed function — NOT a stored column (§8.3: "no
 * new DB column needed, this can be a computed check at render/query time"),
 * matching CLAUDE.md golden rule 5's "never store computed totals" for
 * exactly the same desync-avoidance reason.
 */

/** "A few cents" per docs/DESIGN.md §8.3 — absorbs receipt-printer rounding, not real data errors. */
export const SUM_MISMATCH_TOLERANCE_CENTS = 3;

export interface ReceiptSumCheckInput {
  lineItems: { lineTotalCents: number }[];
  taxCents: number | null;
  tipCents: number | null;
  totalCents: number | null;
}

export interface ReceiptSumCheckResult {
  /** True when the receipt should be visibly flagged (mismatch beyond tolerance, OR no total to check against at all). */
  isMismatched: boolean;
  /** sum(lineTotalCents) + taxCents + tipCents. Always computable (missing tax/tip treated as 0). */
  computedSumCents: number;
  /** null only when `totalCents` itself is null (nothing to compare against). */
  differenceCents: number | null;
}

export function computeReceiptSumMismatch(input: ReceiptSumCheckInput): ReceiptSumCheckResult {
  const lineItemSumCents = input.lineItems.reduce((sum, item) => sum + item.lineTotalCents, 0);
  const computedSumCents = lineItemSumCents + (input.taxCents ?? 0) + (input.tipCents ?? 0);

  if (input.totalCents === null) {
    // Nothing to verify against — an un-checkable receipt is flagged, never
    // silently treated as "fine" (§8.3's "not silently accepted").
    return { isMismatched: true, computedSumCents, differenceCents: null };
  }

  const differenceCents = Math.abs(computedSumCents - input.totalCents);
  return {
    isMismatched: differenceCents > SUM_MISMATCH_TOLERANCE_CENTS,
    computedSumCents,
    differenceCents,
  };
}
