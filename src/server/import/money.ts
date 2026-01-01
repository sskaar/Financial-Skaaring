/**
 * Currency-string <-> integer-cents conversion (docs/DESIGN.md §5, §7.4 step 1).
 *
 * CLAUDE.md golden rule 4: money is always integer cents (`Int`), never
 * floats. Both directions here work in pure integer arithmetic — no
 * `parseFloat` on a decimal string, so there is no floating-point drift to
 * round away (e.g. the classic `0.1 + 0.2` class of bug).
 */

// Matches "-$12.71", "$100.00", "1,234.56", "-1234.56", etc. The cents group
// is optional for robustness, but every real §5 example includes it.
const CURRENCY_RE = /^(-)?\$?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{2}))?$/;

/** Strip `$`/`,`, then parse to signed integer cents. Throws on malformed input. */
export function parseMoneyToCents(raw: string): number {
  const trimmed = raw.trim();
  const match = CURRENCY_RE.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid currency amount: ${JSON.stringify(raw)}`);
  }
  const [, negativeSign, wholePart, centsPart] = match;
  const wholeDigits = wholePart.replace(/,/g, "");
  const centsDigits = centsPart ?? "00";

  // Every operand here is a small non-negative integer parsed from a
  // digit-only string, so this arithmetic is exact within Number's safe
  // integer range for any realistic bank amount.
  const magnitude = Number(wholeDigits) * 100 + Number(centsDigits);
  return negativeSign ? -magnitude : magnitude;
}

/**
 * Inverse of `parseMoneyToCents`, formatting integer cents back to the
 * `"$"`-prefixed two-decimal string form used for bank amounts. Used by
 * the money-parsing fuzz test's round-trip check (§7.5) — not a UI
 * formatter (display formatting is a separate, locale-aware UI-edge
 * concern per CLAUDE.md golden rule 4).
 */
export function formatCentsAsCurrencyString(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100);
  const remainderCents = abs % 100;
  return `${sign}$${dollars}.${String(remainderCents).padStart(2, "0")}`;
}
