/**
 * Receipt <-> Transaction reconciliation — docs/DESIGN.md §8.1 step 4,
 * implementing the now-RESOLVED (§15 item 6) matching rule exactly:
 *   - amount: exact match preferred; otherwise still matches when
 *     abs(transaction.amountCents) is up to 25% higher than
 *     receipt.totalCents (a tip written in after the receipt printed).
 *     Anything beyond that band is not a match.
 *   - date: within a ±3-day window of receipt.purchaseDate.
 *   - merchant: fuzzy match — normalize both (uppercase, trim, collapse
 *     whitespace), then match if either contains the other, or they share a
 *     token >=4 chars in common.
 * On a confident SINGLE match satisfying all three -> reconciled. On ZERO or
 * MULTIPLE candidates -> unmatched, surfaced in the Review Queue for manual
 * linking (src/server/categorization/reviewQueue.ts).
 */
import { prisma } from "@/server/db";
import { addUTCDays } from "@/server/import/dateUtils";

export const RECONCILIATION_DATE_WINDOW_DAYS = 3;

/**
 * abs(transactionAmountCents) must be >= receiptTotalCents (an exact match is
 * the totalCents === totalCents*1 boundary) and <= receiptTotalCents * 1.25.
 * Computed as `absAmount * 4 <= receiptTotalCents * 5` (multiplying both
 * sides by 4 to clear the /4 in "* 1.25 = * 5/4") so the 25% boundary is
 * exact integer-cents arithmetic with zero floating-point rounding risk —
 * important since §8.3 boundary-tests "just under vs. just over" the 25% line.
 */
export function isAmountWithinTipBand(transactionAmountCents: number, receiptTotalCents: number): boolean {
  const absAmount = Math.abs(transactionAmountCents);
  return absAmount >= receiptTotalCents && absAmount * 4 <= receiptTotalCents * 5;
}

function normalizeForMerchantMatch(s: string): string {
  return s.toUpperCase().replace(/\s+/g, " ").trim();
}

const MIN_SHARED_TOKEN_LENGTH = 4;

/**
 * Generic retail-category words that must NOT count as a "shared token"
 * match between two merchant strings — otherwise two entirely different
 * businesses that both happen to be, say, "a warehouse club" or "a pharmacy"
 * would be treated as the same merchant (e.g. "COSTCO WHOLESALE" vs "BULK
 * CLUB WHOLESALE" sharing only the word WHOLESALE, or "TARGET STORE" vs
 * "WALMART STORE" sharing only STORE). Found via independent verification:
 * this heuristic was auto-reconciling receipts to the wrong bank transaction
 * whenever a generic category word happened to overlap and amount/date also
 * lined up. Not an exhaustive list — just the common retail-category nouns
 * likely to appear in real merchant/description strings.
 */
const GENERIC_MERCHANT_STOPWORDS = new Set([
  "STORE",
  "STORES",
  "WHOLESALE",
  "CLUB",
  "PHARMACY",
  "STATION",
  "MARKET",
  "SHOP",
  "SHOPPE",
  "CAFE",
  "ELECTRONICS",
  "CLOTHING",
  "GAS",
  "GROCERY",
  "GROCERIES",
  "SUPERMARKET",
  "SUPERCENTER",
  "RESTAURANT",
  "EXPRESS",
  "SUPER",
  "RETAIL",
  "OUTLET",
  "CENTER",
  "CENTRE",
  "COMPANY",
  "INC",
  "LLC",
]);

/**
 * §8.1 step 4's merchant fuzzy-match heuristic. Not sophisticated by design
 * (the spec explicitly says it doesn't need to be) — just testable: either
 * normalized string contains the other, or they share a *meaningful* token
 * of at least 4 characters (excluding generic retail-category words like
 * STORE/WHOLESALE/PHARMACY that don't actually identify a specific
 * merchant — see GENERIC_MERCHANT_STOPWORDS).
 */
export function fuzzyMerchantMatch(receiptMerchant: string | null, other: string | null): boolean {
  if (!receiptMerchant || !other) return false;

  const a = normalizeForMerchantMatch(receiptMerchant);
  const b = normalizeForMerchantMatch(other);
  if (a.length === 0 || b.length === 0) return false;
  if (a.includes(b) || b.includes(a)) return true;

  const isMeaningfulToken = (t: string) => t.length >= MIN_SHARED_TOKEN_LENGTH && !GENERIC_MERCHANT_STOPWORDS.has(t);
  const tokensA = a.split(" ").filter(isMeaningfulToken);
  const tokensB = new Set(b.split(" ").filter(isMeaningfulToken));
  return tokensA.some((t) => tokensB.has(t));
}

export interface ReconciliationResult {
  status: "reconciled" | "unmatched";
  transactionId: string | null;
}

/**
 * Runs §8.1 step 4 for one Receipt and persists the outcome
 * (`Receipt.status` + `Receipt.transactionId`). Idempotent: re-running this
 * on an already-reconciled receipt re-evaluates candidates without being
 * blocked by the receipt's own previously-linked transaction (see the `OR`
 * in the candidate query below).
 */
export async function reconcileReceipt(receiptId: string): Promise<ReconciliationResult> {
  const receipt = await prisma.receipt.findUniqueOrThrow({ where: { id: receiptId } });
  const { totalCents, purchaseDate, merchant } = receipt;

  // All three criteria require data we don't have without an amount, a date
  // to window against, and a merchant to fuzzy-match — rather than guessing,
  // this is unmatched by construction (§8.1 step 4's "zero matches" case).
  if (totalCents === null || purchaseDate === null || merchant === null) {
    await prisma.receipt.update({ where: { id: receiptId }, data: { status: "unmatched" } });
    return { status: "unmatched", transactionId: null };
  }

  const windowStart = addUTCDays(purchaseDate, -RECONCILIATION_DATE_WINDOW_DAYS);
  const windowEnd = addUTCDays(purchaseDate, RECONCILIATION_DATE_WINDOW_DAYS);

  const candidates = await prisma.transaction.findMany({
    where: {
      postedDate: { gte: windowStart, lte: windowEnd },
      // Exclude transactions already reconciled to a DIFFERENT receipt (a
      // Transaction<->Receipt link is one-to-one, §6's `transactionId
      // String? @unique`), but allow this receipt's own already-linked
      // transaction back in so re-running reconciliation is idempotent.
      OR: [{ receipt: null }, { receipt: { id: receiptId } }],
    },
  });

  const matches = candidates.filter(
    (transaction) =>
      isAmountWithinTipBand(transaction.amountCents, totalCents) &&
      (fuzzyMerchantMatch(merchant, transaction.merchant) ||
        fuzzyMerchantMatch(merchant, transaction.normalizedDesc)),
  );

  if (matches.length !== 1) {
    await prisma.receipt.update({ where: { id: receiptId }, data: { status: "unmatched" } });
    return { status: "unmatched", transactionId: null };
  }

  const match = matches[0];
  await prisma.receipt.update({
    where: { id: receiptId },
    data: { status: "reconciled", transactionId: match.id },
  });
  return { status: "reconciled", transactionId: match.id };
}

/**
 * Manual linking for the Review Queue's unmatched-receipt picker (docs/DESIGN.md
 * §8.1 step 4's "surface in Review Queue for manual linking"). A user
 * explicitly picking a transaction overrides the automated heuristic
 * entirely — no re-validation of the amount/date/merchant rules, since a
 * human looking at both records is the whole point of the manual path.
 */
export async function manuallyLinkReceipt(receiptId: string, transactionId: string): Promise<void> {
  const transaction = await prisma.transaction.findUnique({
    where: { id: transactionId },
    include: { receipt: true },
  });
  if (!transaction) {
    throw new Error(`Unknown transactionId: ${transactionId}`);
  }
  if (transaction.receipt && transaction.receipt.id !== receiptId) {
    throw new Error("That transaction is already linked to a different receipt");
  }

  await prisma.receipt.update({
    where: { id: receiptId },
    data: { status: "reconciled", transactionId },
  });
}
