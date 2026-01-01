/**
 * Fingerprint computation (docs/DESIGN.md §7.3).
 *
 * `fingerprint = sha256(accountId | postedDate(YYYY-MM-DD) | amountCents |
 * normalizedDesc | balanceCents?)`
 *
 * - Posted rows include `balanceCents` in the hash (disambiguates two
 *   identical same-day purchases with different running balances).
 * - Pending rows have `balanceCents = null`; the hash excludes that segment
 *   entirely (not just an empty placeholder) so a later posted row with a
 *   real balance is a genuinely different hash — the pending row's
 *   fingerprint is a weaker, provisional identity, replaced in place by the
 *   pending->posted upgrade (§7.4 step 6), not matched by it.
 *
 * Pure and deterministic — Node's built-in `crypto`, no external state.
 */
import { createHash } from "node:crypto";
import { formatDateYYYYMMDD } from "./dateUtils";

export interface FingerprintInput {
  accountId: string;
  postedDate: Date;
  amountCents: number;
  normalizedDesc: string;
  /** null for pending rows; excluded from the hash when null (see above). */
  balanceCents: number | null;
}

// Delimiter-collision guard: `normalizedDesc` (unlike the other parts, which
// are IDs/dates/integers with a fixed, constrained alphabet) is derived from
// free-form bank description text and is not guaranteed to exclude the `|`
// join delimiter. Without escaping, a normalizedDesc containing a literal
// "|" could absorb what would otherwise be a separate segment (e.g. the
// balanceCents suffix), making two semantically-different inputs hash
// identically — a false "exact duplicate" that silently drops a genuinely
// distinct transaction (violates §7.5 / CLAUDE.md's dedup golden rules).
// Escaping every part before joining (backslash-escape `\` and `|`) makes
// the join unambiguous regardless of what characters normalizedDesc
// contains, while leaving the hash of any input that never contains `\` or
// `|` byte-for-byte identical to the unescaped join.
function escapeFingerprintPart(part: string): string {
  return part.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

export function computeFingerprint(input: FingerprintInput): string {
  const parts = [
    input.accountId,
    formatDateYYYYMMDD(input.postedDate),
    String(input.amountCents),
    input.normalizedDesc,
  ];
  if (input.balanceCents !== null) {
    parts.push(String(input.balanceCents));
  }
  const payload = parts.map(escapeFingerprintPart).join("|");
  return createHash("sha256").update(payload).digest("hex");
}
