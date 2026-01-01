/**
 * Pure math behind the Money tab (docs/DESIGN.md §10.10). No database here.
 *
 * Signed balance: what an account is worth to the household. A checking or
 * savings balance counts as itself; a credit card or loan balance (which Plaid
 * reports as the amount OWED, positive) counts as its negative. Net worth is
 * the sum of signed balances.
 */

const LIABILITY_TYPES = new Set(["credit", "loan"]);

export interface AccountKind {
  name: string;
  plaidType: string | null;
}

/** Is this account money owed rather than money held? Falls back to the name until Plaid has told us its type. */
export function isLiability(account: AccountKind): boolean {
  if (account.plaidType) return LIABILITY_TYPES.has(account.plaidType);
  return /credit\s*card/i.test(account.name);
}

/** The account's raw balance as the bank reports it -> its signed worth. */
export function signedBalanceCents(account: AccountKind, reportedCents: number): number {
  return isLiability(account) ? -reportedCents : reportedCents;
}

export interface BalancePoint {
  day: string; // "YYYY-MM-DD"
  signedCents: number;
}

export interface DatedAmount {
  day: string; // "YYYY-MM-DD" posted day
  amountCents: number; // signed from the account's view: credits positive, debits negative
}

/**
 * Signed balance at the END of `day`, worked backwards from the nearest known
 * balance on or after it (`anchors`, any order). Undoing a posted transaction
 * means subtracting its amount: money that arrived after `day` wasn't there yet.
 *
 * For a liability the transaction sign flips in the bank's own books (a purchase
 * raises what is owed), but Plaid reports debits positive and credits negative for
 * every account type, so `amountCents` here must already be in app convention
 * (credit positive = more money for the household), which holds for assets AND for
 * liabilities seen as signed worth (a purchase lowers worth). Returns null when no
 * anchor exists on or after `day`.
 */
export function signedBalanceOnDay(day: string, anchors: BalancePoint[], transactions: DatedAmount[]): number | null {
  let anchor: BalancePoint | null = null;
  for (const a of anchors) {
    if (a.day >= day && (anchor === null || a.day < anchor.day)) anchor = a;
  }
  if (anchor === null) return null;
  let balance = anchor.signedCents;
  for (const t of transactions) {
    if (t.day > day && t.day <= anchor.day) balance -= t.amountCents;
  }
  return balance;
}

/** Every "YYYY-MM-DD" from `from` to `to` inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}
