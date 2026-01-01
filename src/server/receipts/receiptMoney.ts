/**
 * Decimal-string -> integer-cents conversion for AI-extracted receipt
 * amounts (docs/DESIGN.md §8.1 step 2, CLAUDE.md golden rule 2). Reuses
 * src/server/import/money.ts's `parseMoneyToCents` exactly — the same rigor
 * (no floats, exact integer arithmetic, supports comma-grouped thousands and
 * an optional leading `$`) applies whether the decimal string came from a
 * bank or was read by the AI off a photographed receipt.
 *
 * The only additions here are:
 *   1. Null-handling — many receipt money fields (tip, unit price, subtotal)
 *      are legitimately absent, unlike a bank's amount field.
 *   2. Defensive error-swallowing — the AI's output is untrusted external
 *      input (CLAUDE.md golden rule 6). A single malformed/garbled amount
 *      string (e.g. the model returning "N/A" despite instructions) must not
 *      crash the whole extraction; it's treated the same as "not present"
 *      (null), with the raw value logged for visibility.
 */
import { parseMoneyToCents } from "@/server/import/money";

export function parseReceiptMoneyToCents(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  try {
    return parseMoneyToCents(trimmed);
  } catch {
    console.error(`[receipts] AI returned an unparseable currency amount: ${JSON.stringify(raw)}`);
    return null;
  }
}
