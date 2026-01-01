import { describe, expect, it } from "vitest";
import {
  CATEGORIZE_MODEL,
  FALLBACK_PRICING,
  MODEL_PRICING,
  RECEIPT_VISION_MODEL,
  estimateCostUsd,
} from "@/server/ai/models";

describe("which model runs which job", () => {
  it("sorts transactions and receipt line items on Haiku, and reads receipt photos on a vision-grade model", () => {
    expect(CATEGORIZE_MODEL).toBe("claude-haiku-5-5");
    expect(RECEIPT_VISION_MODEL).toBe("claude-opus-5");
  });

  it("has a price for every model it uses, so no real call is priced by the fallback", () => {
    expect(MODEL_PRICING[CATEGORIZE_MODEL]).toBeDefined();
    expect(MODEL_PRICING[RECEIPT_VISION_MODEL]).toBeDefined();
  });
});

describe("estimateCostUsd", () => {
  it("prices Haiku 5.5 at $0.10 in / $0.50 out per million tokens", () => {
    expect(estimateCostUsd("claude-haiku-5-5", 1_000_000, 0)).toBeCloseTo(0.1, 10);
    expect(estimateCostUsd("claude-haiku-5-5", 0, 1_000_000)).toBeCloseTo(0.5, 10);
  });

  it("prices Opus 5 at $5 in / $25 out per million tokens", () => {
    expect(estimateCostUsd("claude-opus-5", 1_000_000, 1_000_000)).toBeCloseTo(30, 10);
  });

  it("a typical categorize call (about 3.8K in, 40 out) costs a fraction of a cent on Haiku", () => {
    const haiku = estimateCostUsd("claude-haiku-5-5", 3800, 40);
    const opus = estimateCostUsd("claude-opus-5", 3800, 40);
    expect(haiku).toBeLessThan(0.0005);
    expect(opus / haiku).toBeGreaterThan(40); // the saving this change is for
  });

  it("prices an unknown model at the most expensive known rate rather than hiding spend", () => {
    expect(estimateCostUsd("some-future-model", 1_000_000, 1_000_000)).toBeCloseTo(
      FALLBACK_PRICING.inputUsdPerMillion + FALLBACK_PRICING.outputUsdPerMillion,
      10,
    );
    expect(FALLBACK_PRICING).toEqual(MODEL_PRICING["claude-opus-5"]);
  });

  it("is zero for zero tokens", () => {
    expect(estimateCostUsd("claude-haiku-5-5", 0, 0)).toBe(0);
  });
});
