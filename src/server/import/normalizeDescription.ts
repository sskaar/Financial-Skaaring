/**
 * Description normalization (docs/DESIGN.md §7.2).
 *
 * Produces a stable `normalizedDesc` used for fingerprinting (§7.3) and rule
 * matching (§9), plus a best-effort `merchant` extraction. Pure and
 * deterministic per CLAUDE.md golden rule 8 — no clock/locale dependence.
 *
 * Implements the 6 numbered steps verbatim, with one deliberate refinement
 * to step 4 documented inline below (see REFERENCE_CODE_RE).
 */

export interface NormalizedDescription {
  normalizedDesc: string;
  /** Best-effort merchant name, or null if nothing meaningful remained. */
  merchant: string | null;
}

const WHITESPACE_RE = /\s+/g;

// Step 2: "Remove the trailing/inline (PENDING) token." Tolerant of stray
// internal spacing ("( PENDING )") since real exports are inconsistent.
const PENDING_TAG_RE = /\(\s*PENDING\s*\)/g;

// Step 3: "Remove known noise tokens: POS, DDA, PREAUTH, leading terminal IDs
// (^\d{3,6}\s), PURCHASE, AUTH."
const LEADING_TERMINAL_ID_RE = /^\d{3,6}\s+/;
const NOISE_TOKEN_RE = /\b(POS|DDA|PREAUTH|PURCHASE|AUTH)\b/g;

// Step 4a: "Remove masked digit runs (\b0{4,}\b)".
const MASKED_DIGITS_RE = /\b0{4,}\b/g;

// Step 4b: "standalone reference/auth codes matching \b[A-Z0-9]{10,}\b".
//
// DEVIATION (documented, not guessed around): applied fully literally, this
// regex also matches purely-alphabetic 10+ letter merchant names — e.g. the
// §7.2 worked example itself, "STEAMGAMES" (10 letters), inside
// "STEAMGAMES.COM". A literal implementation would delete the merchant name
// that the very same spec paragraph names as the expected extracted
// `merchant` result, and would do so identically for both the pending and
// posted forms — so the required "both forms normalize to the SAME
// normalizedDesc" test would still pass, but merchant extraction would
// produce garbage (e.g. "BELLEVUE" or ".COM" instead of "STEAMGAMES.COM").
//
// Real auth/reference/trace codes in the wild are never bare dictionary
// words, but they ARE commonly purely numeric (ACH traces, wire references,
// instant-transfer references) as well as alphanumeric mixes — only purely
// *alphabetic* runs are the false-positive case (merchant names). So the
// requirement added here is narrower than an earlier revision of this file
// used: a candidate token must contain at least one digit to be treated as a
// reference code (no requirement that it also contain a letter). This
// preserves purely-alphabetic merchant tokens (STEAMGAMES) while stripping
// both purely-numeric codes (e.g. "0000123456789") and alphanumeric-mix
// codes (e.g. "13XLBAG0EVQ9").
const REFERENCE_CODE_RE = /\b(?=[A-Z0-9]*\d)[A-Z0-9]{10,}\b/g;

// Step 5 (merchant extraction only): trailing "CITY ST" suffix. Recognized
// only when the last token is a real two-letter US state/DC abbreviation, to
// avoid false-positives against ordinary two-letter merchant tokens.
const US_STATE_CODES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA",
  "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD",
  "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ",
  "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC",
  "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
  "DC",
]);

const MAX_MERCHANT_TOKENS = 4;

function collapseWhitespace(s: string): string {
  return s.replace(WHITESPACE_RE, " ").trim();
}

/**
 * Step 5-6 merchant extraction: strip a trailing city/state suffix (best
 * effort — per §7.2 step 5, this ambiguity is allowed to remain in
 * `normalizedDesc`, only `merchant` needs it removed), then take the first
 * 1-4 remaining tokens.
 */
function extractMerchant(normalizedDesc: string): string | null {
  const tokens = normalizedDesc.split(" ").filter(Boolean);
  if (tokens.length === 0) return null;

  let merchantTokens = tokens;
  const last = tokens[tokens.length - 1];
  if (tokens.length >= 2 && US_STATE_CODES.has(last)) {
    // Drop the state code, and (best effort) one preceding token as the
    // city name. Multi-word cities ("SAN DIEGO") aren't fully handled —
    // acceptable per §7.2's explicit "if removal is ambiguous" allowance.
    merchantTokens = tokens.slice(0, -1);
    if (merchantTokens.length > 1) {
      merchantTokens = merchantTokens.slice(0, -1);
    }
  }

  const meaningful = merchantTokens.slice(0, MAX_MERCHANT_TOKENS);
  return meaningful.length > 0 ? meaningful.join(" ") : null;
}

export function normalizeDescription(rawDescription: string): NormalizedDescription {
  // Step 1: uppercase; collapse whitespace; trim.
  let s = collapseWhitespace(rawDescription.toUpperCase());

  // Step 2: remove (PENDING) tag.
  s = collapseWhitespace(s.replace(PENDING_TAG_RE, " "));

  // Step 3: leading terminal ID + noise tokens.
  s = collapseWhitespace(s.replace(LEADING_TERMINAL_ID_RE, ""));
  s = collapseWhitespace(s.replace(NOISE_TOKEN_RE, " "));

  // Step 4: masked digit runs + standalone reference/auth codes.
  s = collapseWhitespace(s.replace(MASKED_DIGITS_RE, " "));
  s = collapseWhitespace(s.replace(REFERENCE_CODE_RE, " "));

  const normalizedDesc = s;
  const merchant = extractMerchant(normalizedDesc);

  return { normalizedDesc, merchant };
}
