import { describe, expect, it } from "vitest";
import { computeReceiptSumMismatch, SUM_MISMATCH_TOLERANCE_CENTS } from "../sumCheck";

/**
 * docs/DESIGN.md §8.2/§8.3: "Sum of line items + tax + tip equals the
 * reconciled transaction amount within tolerance; mismatches beyond
 * tolerance are flagged, not silently accepted."
 */
describe("computeReceiptSumMismatch", () => {
  it("is not flagged when line items + tax + tip exactly equal the total", () => {
    const result = computeReceiptSumMismatch({
      lineItems: [{ lineTotalCents: 500 }, { lineTotalCents: 300 }],
      taxCents: 64,
      tipCents: null,
      totalCents: 864,
    });
    expect(result.isMismatched).toBe(false);
    expect(result.computedSumCents).toBe(864);
    expect(result.differenceCents).toBe(0);
  });

  it("includes tip in the computed sum when present", () => {
    const result = computeReceiptSumMismatch({
      lineItems: [{ lineTotalCents: 1000 }],
      taxCents: 80,
      tipCents: 200,
      totalCents: 1280,
    });
    expect(result.isMismatched).toBe(false);
    expect(result.computedSumCents).toBe(1280);
  });

  it("treats null tax/tip as zero when summing (not present on many receipts)", () => {
    const result = computeReceiptSumMismatch({
      lineItems: [{ lineTotalCents: 1000 }],
      taxCents: null,
      tipCents: null,
      totalCents: 1000,
    });
    expect(result.isMismatched).toBe(false);
    expect(result.computedSumCents).toBe(1000);
  });

  it("is not flagged exactly at the tolerance boundary", () => {
    const result = computeReceiptSumMismatch({
      lineItems: [{ lineTotalCents: 500 }],
      taxCents: 40,
      tipCents: null,
      totalCents: 500 + 40 + SUM_MISMATCH_TOLERANCE_CENTS,
    });
    expect(result.isMismatched).toBe(false);
    expect(result.differenceCents).toBe(SUM_MISMATCH_TOLERANCE_CENTS);
  });

  it("is flagged just beyond the tolerance boundary", () => {
    const result = computeReceiptSumMismatch({
      lineItems: [{ lineTotalCents: 500 }],
      taxCents: 40,
      tipCents: null,
      totalCents: 500 + 40 + SUM_MISMATCH_TOLERANCE_CENTS + 1,
    });
    expect(result.isMismatched).toBe(true);
  });

  it("is flagged for a receipt whose amounts clearly don't add up", () => {
    const result = computeReceiptSumMismatch({
      lineItems: [{ lineTotalCents: 500 }, { lineTotalCents: 700 }],
      taxCents: 50,
      tipCents: null,
      totalCents: 2000, // way more than 500 + 700 + 50 = 1250
    });
    expect(result.isMismatched).toBe(true);
    expect(result.computedSumCents).toBe(1250);
    expect(result.differenceCents).toBe(750);
  });

  it("treats a missing total as flagged (unverifiable) rather than silently accepted", () => {
    const result = computeReceiptSumMismatch({
      lineItems: [{ lineTotalCents: 500 }],
      taxCents: null,
      tipCents: null,
      totalCents: null,
    });
    expect(result.isMismatched).toBe(true);
    expect(result.differenceCents).toBeNull();
    expect(result.computedSumCents).toBe(500);
  });
});
