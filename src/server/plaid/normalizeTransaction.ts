/**
 * Plaid transaction normalization (docs/DESIGN.md §7.6).
 *
 * Converts a `PlaidTransactionInfo` (already sign-flipped to this app's
 * convention by the adapter — see the comment on `amountCents` below) into
 * the shape stored in the `Transaction` table (§7.2-7.3), with a deterministic
 * `(accountId, fingerprint)` for dedup. Pure and deterministic per CLAUDE.md golden rule 8 — reuses
 * `normalizeDescription` and `computeFingerprint` byte-for-byte rather than
 * reimplementing either.
 */
import type { PlaidTransactionInfo } from "./adapter";
import { normalizeDescription } from "../import/normalizeDescription";
import { computeFingerprint } from "../import/computeFingerprint";

export interface NormalizedPlaidTransaction {
  postedDate: Date;
  rawDescription: string;
  normalizedDesc: string;
  merchant: string | null;
  amountCents: number;
  status: "pending" | "posted";
  fingerprint: string;
}

/** Parse a Plaid "YYYY-MM-DD" date string into a UTC-midnight Date, matching
 * dateUtils.ts's established convention (every date in this codebase is a
 * UTC-midnight Date, never a timezone-aware instant). */
function parseIsoDateUTC(isoDate: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) {
    throw new Error(`Invalid Plaid isoDate: ${JSON.stringify(isoDate)}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return new Date(Date.UTC(year, month - 1, day));
}

export function normalizeplaidTransaction(
  txn: PlaidTransactionInfo,
  accountId: string,
): NormalizedPlaidTransaction {
  const postedDate = parseIsoDateUTC(txn.isoDate);
  const rawDescription = txn.merchantName ?? txn.name;
  const { normalizedDesc, merchant } = normalizeDescription(rawDescription);

  // amountCents is passed through UNCHANGED. The PlaidAdapter contract
  // guarantees it has already been negated from Plaid's raw sign convention
  // (Plaid: debit=positive/credit=negative) to this app's convention
  // (negative=debit/positive=credit) before this function ever sees it — see
  // docs/DESIGN.md §7.6 and the adapter interface's own doc comment. This
  // function does no sign math of its own; it trusts that flip already
  // happened upstream.
  const amountCents = txn.amountCents;

  const status: "pending" | "posted" = txn.pending ? "pending" : "posted";

  // Plaid never provides a running per-transaction balance, so balanceCents
  // is always null here — same "weak"/provisional fingerprint category as a
  // pending row (§7.3).
  const fingerprint = computeFingerprint({
    accountId,
    postedDate,
    amountCents,
    normalizedDesc,
    balanceCents: null,
  });

  return {
    postedDate,
    rawDescription,
    normalizedDesc,
    merchant,
    amountCents,
    status,
    fingerprint,
  };
}
