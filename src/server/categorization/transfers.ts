/**
 * Money moving between the household's own accounts — savings to checking, or a
 * payment from checking to the credit card — is neither spending nor income.
 * Left to the categorizer, the withdrawal leg lands in the Review Queue as a
 * $5,000 "purchase" and the deposit leg looks like a paycheck candidate; a card
 * payment double-counts the card's own purchases.
 *
 * A transfer is recognised as a PAIR: a debit and a credit that
 *   - are equal and opposite in amount,
 *   - sit in DIFFERENT accounts,
 *   - post within TRANSFER_WINDOW_DAYS of each other, and
 *   - whose descriptions BOTH carry transfer wording: TRANSFER, PAYMENT or PMT, or
 *     the abbreviations banks use for them (XFR, TRF, TFR — some banks write
 *     "INTERNET XFR TO CHECKG").
 * The keyword rule on both legs is what keeps a coincidence (a $20 Target
 * purchase and a $20 Zelle from a friend) from being swallowed as a transfer and
 * hidden from the budget. A lone leg — a transfer to an account that isn't
 * connected — never pairs, so it stays in review: that money really did leave.
 *
 * Both legs are recorded `reviewed = true`, no budget line, `categorizedBy =
 * "transfer"` (same shape as a deposit, see deposits.ts), so they count toward no
 * line and are excluded from income matching. Anything the household already
 * decided by hand (`user`) is never touched, nor is an excluded row.
 */
import { prisma } from "@/server/db";

export const TRANSFER_PROVENANCE = "transfer";

/** Card payments post a few days after the bank debit; transfers are usually same-day. */
export const TRANSFER_WINDOW_DAYS = 5;

const TRANSFER_WORDS = /\b(TRANSFER|XFR|TRF|TFR|PAYMENT|PMT)\b/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface TransferCandidate {
  id: string;
  accountId: string;
  amountCents: number;
  postedDate: Date;
  normalizedDesc: string;
}

export interface TransferPair {
  debitId: string;
  creditId: string;
}

/** Pure pairing logic over already-filtered candidates (see markTransferPairs for the filtering). */
export function findTransferPairs(candidates: ReadonlyArray<TransferCandidate>): TransferPair[] {
  const looksLikeTransfer = (c: TransferCandidate) => TRANSFER_WORDS.test(c.normalizedDesc);
  const debits = candidates
    .filter((c) => c.amountCents < 0 && looksLikeTransfer(c))
    .sort((a, b) => a.postedDate.getTime() - b.postedDate.getTime() || a.id.localeCompare(b.id));
  const credits = candidates.filter((c) => c.amountCents > 0 && looksLikeTransfer(c));

  const claimed = new Set<string>();
  const pairs: TransferPair[] = [];

  for (const debit of debits) {
    let best: TransferCandidate | undefined;
    let bestGap = Infinity;
    for (const credit of credits) {
      if (claimed.has(credit.id)) continue;
      if (credit.amountCents !== -debit.amountCents) continue;
      if (credit.accountId === debit.accountId) continue;
      const gap = Math.abs(credit.postedDate.getTime() - debit.postedDate.getTime());
      if (gap > TRANSFER_WINDOW_DAYS * DAY_MS) continue;
      // Closest in time wins; ties broken by id so the result never depends on row order.
      if (gap < bestGap || (gap === bestGap && best !== undefined && credit.id < best.id)) {
        best = credit;
        bestGap = gap;
      }
    }
    if (best) {
      claimed.add(best.id);
      pairs.push({ debitId: debit.id, creditId: best.id });
    }
  }
  return pairs;
}

// The SQL below only narrows what is fetched ("TRF" will also catch a
// description like "STRFRY"); `findTransferPairs`' word-boundary regex is the
// real test, so a substring hit alone never makes something a transfer.

/**
 * Finds transfer pairs among everything not yet decided and records both legs.
 * Safe to run repeatedly (already-marked rows are skipped), and it has to be run
 * over ALL candidates rather than just new ones, because the two legs of one
 * transfer can arrive in different syncs. Returns how many pairs were marked.
 */
export async function markTransferPairs(): Promise<number> {
  const candidates = await prisma.transaction.findMany({
    where: {
      status: "posted",
      excludedFromBudget: false,
      receipt: null,
      OR: [{ categorizedBy: null }, { categorizedBy: { notIn: ["user", TRANSFER_PROVENANCE] } }],
      AND: [
        {
          OR: [
            { normalizedDesc: { contains: "TRANSFER" } },
            { normalizedDesc: { contains: "XFR" } },
            { normalizedDesc: { contains: "TRF" } },
            { normalizedDesc: { contains: "TFR" } },
            { normalizedDesc: { contains: "PAYMENT" } },
            { normalizedDesc: { contains: "PMT" } },
          ],
        },
      ],
    },
    select: { id: true, accountId: true, amountCents: true, postedDate: true, normalizedDesc: true },
  });

  const pairs = findTransferPairs(candidates);
  for (const { debitId, creditId } of pairs) {
    await prisma.transaction.updateMany({
      where: { id: { in: [debitId, creditId] } },
      data: {
        budgetLineId: null,
        itemCategoryId: null,
        confidence: 1,
        categorizedBy: TRANSFER_PROVENANCE,
        reviewed: true,
      },
    });
  }
  return pairs.length;
}

/** Both legs of every recorded transfer, newest first, for the Review page's collapsed list. */
export async function listTransfers() {
  return prisma.transaction.findMany({
    where: { categorizedBy: TRANSFER_PROVENANCE, excludedFromBudget: false },
    orderBy: [{ postedDate: "desc" }, { amountCents: "asc" }],
    select: {
      id: true,
      postedDate: true,
      normalizedDesc: true,
      amountCents: true,
      account: { select: { name: true } },
    },
  });
}
