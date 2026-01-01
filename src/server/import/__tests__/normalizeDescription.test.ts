import { describe, expect, it } from "vitest";
import { normalizeDescription } from "../normalizeDescription";

/**
 * docs/DESIGN.md §7.2 — unit test table of real-world-messy descriptions,
 * explicitly required to include the Steam example from §5 in BOTH its
 * pending and posted forms, asserting they normalize to the SAME
 * normalizedDesc.
 */
describe("normalizeDescription", () => {
  const STEAM_PENDING =
    "16123 POS DDA PREAUTH STEAMGAMES.COM BELLEVUE WA 00000000 13XLBAG0EVQ9  (Pending)";
  // Plausible posted form: no terminal ID prefix, no (Pending) tag, a
  // different (real) auth/reference code — as a real bank export would show
  // once the same purchase settles.
  const STEAM_POSTED = "POS DDA STEAMGAMES.COM BELLEVUE WA 00000000 9F3KQ7WLM2Z8";

  it("normalizes the literal §5 Steam PENDING example to the documented merchant", () => {
    const result = normalizeDescription(STEAM_PENDING);
    expect(result.normalizedDesc).toBe("STEAMGAMES.COM BELLEVUE WA");
    expect(result.merchant).toBe("STEAMGAMES.COM");
  });

  it("normalizes the Steam POSTED form to the same normalizedDesc as PENDING", () => {
    const pending = normalizeDescription(STEAM_PENDING);
    const posted = normalizeDescription(STEAM_POSTED);
    expect(posted.normalizedDesc).toBe(pending.normalizedDesc);
    expect(posted.merchant).toBe(pending.merchant);
  });

  it("is insensitive to irregular whitespace and (PENDING) casing/spacing", () => {
    const messy =
      "  16123   POS  DDA   PREAUTH   STEAMGAMES.COM   BELLEVUE   WA   00000000   13XLBAG0EVQ9   (PENDING)  ";
    const result = normalizeDescription(messy);
    expect(result.normalizedDesc).toBe("STEAMGAMES.COM BELLEVUE WA");
  });

  // General real-world-messy description table (§7.2's requirement to
  // "write a unit test table with real-world messy descriptions").
  const table: { raw: string; normalizedDesc: string; merchant: string | null }[] = [
    {
      raw: STEAM_PENDING,
      normalizedDesc: "STEAMGAMES.COM BELLEVUE WA",
      merchant: "STEAMGAMES.COM",
    },
    { raw: "Deposit", normalizedDesc: "DEPOSIT", merchant: "DEPOSIT" },
    {
      raw: "4402 POS PURCHASE GROCER #1234 SAN DIEGO CA 00000000 AB12CD34EF56",
      normalizedDesc: "GROCER #1234 SAN DIEGO CA",
      merchant: "GROCER #1234 SAN",
    },
    {
      raw: "5566 POS DDA PREAUTH TARGET T-1234 MINNEAPOLIS MN 00000000 ZQ88LKD0912X",
      normalizedDesc: "TARGET T-1234 MINNEAPOLIS MN",
      merchant: "TARGET T-1234",
    },
    {
      raw: "3001 POS DDA PREAUTH WAL-MART #4455 BENTONVILLE AR 00000000 K3J8H2G1F0Q9",
      normalizedDesc: "WAL-MART #4455 BENTONVILLE AR",
      merchant: "WAL-MART #4455",
    },
    { raw: "CHECK 1042", normalizedDesc: "CHECK 1042", merchant: "CHECK 1042" },
  ];

  it.each(table)(
    "normalizes %j",
    ({ raw, normalizedDesc, merchant }) => {
      const result = normalizeDescription(raw);
      expect(result.normalizedDesc).toBe(normalizedDesc);
      expect(result.merchant).toBe(merchant);
    },
  );

  it("is pure: calling it twice on the same input yields identical output", () => {
    const a = normalizeDescription(STEAM_PENDING);
    const b = normalizeDescription(STEAM_PENDING);
    expect(a).toEqual(b);
  });

  it("returns null merchant for an empty/whitespace-only description", () => {
    expect(normalizeDescription("").merchant).toBeNull();
    expect(normalizeDescription("   ").merchant).toBeNull();
  });

  // Regression test: a purely-numeric 10+ digit reference/trace code (ACH
  // trace, wire reference, instant-transfer reference — a common real-world
  // bank-statement pattern) must be stripped by step 4's reference-code rule just
  // like an alphanumeric-mixed one, so a pending row and its later posted
  // settlement (which legitimately carry *different* trace numbers) still
  // normalize to the SAME normalizedDesc and can be matched for the
  // pending->posted upgrade (§7.4 step 6). An earlier revision of
  // REFERENCE_CODE_RE required a candidate token to contain both a digit
  // AND a letter, which left purely-numeric codes like "0000123456789"
  // un-stripped.
  it("strips purely-numeric 10+ digit reference/trace codes (not just alphanumeric-mixed ones)", () => {
    const pending = normalizeDescription(
      "5566 POS DDA PREAUTH ACME CORP PAYMENT 00000000 0000123456789 (Pending)",
    );
    const posted = normalizeDescription(
      "POS DDA ACME CORP PAYMENT 00000000 0000987654321",
    );
    expect(pending.normalizedDesc).toBe("ACME CORP PAYMENT");
    expect(posted.normalizedDesc).toBe("ACME CORP PAYMENT");
    expect(pending.normalizedDesc).toBe(posted.normalizedDesc);
  });

  it("still preserves a purely-alphabetic 10+ letter merchant token (no digits) as a false positive guard", () => {
    // STEAMGAMES is 10 letters, no digits — must NOT be treated as a
    // reference code even though it meets the length threshold.
    expect(normalizeDescription("STEAMGAMES.COM").merchant).toBe("STEAMGAMES.COM");
  });
});
