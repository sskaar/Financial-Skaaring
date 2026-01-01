/**
 * Which Claude model each AI job uses, and what each model costs
 * (docs/DESIGN.md §11.1). Plain constants and one pure function — no Prisma, no
 * SDK — so the adapter, the usage log and the /settings page all read the same
 * numbers.
 *
 * Two jobs, two models, on purpose:
 *   - CATEGORIZE_MODEL sorts one short piece of text (a merchant name or a
 *     receipt line item) into a fixed list of categories. That is a small,
 *     high-volume classification job, so it runs on the cheapest current model,
 *     Haiku: a receipt is dozens of calls, and every transaction is one.
 *   - RECEIPT_VISION_MODEL reads a photographed receipt. Misreading a total or
 *     dropping a line corrupts money data, and it's one call per receipt, so
 *     accuracy is worth the higher per-call price there.
 *
 * Exact model strings, no date suffixes.
 */
export const CATEGORIZE_MODEL = "claude-haiku-5-5";
export const RECEIPT_VISION_MODEL = "claude-opus-5";

export interface ModelPricing {
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
}

/**
 * Published per-million-token rates. Haiku 5.5's are for prompts up to 100K
 * tokens (a categorize call is about 4K). Keyed by model string because every
 * AiUsageLog row records its model, so history priced before a model change is
 * still priced at the rate it actually ran at.
 */
export const MODEL_PRICING: Record<string, ModelPricing> = {
  "claude-haiku-5-5": { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
  "claude-opus-5": { inputUsdPerMillion: 5.0, outputUsdPerMillion: 25.0 },
};

/**
 * Rate for a model string we don't have a price for (an old row, a typo): the
 * most expensive one we know. An estimate that is too high is a harmless
 * surprise; one that is too low hides spend.
 */
export const FALLBACK_PRICING: ModelPricing = MODEL_PRICING["claude-opus-5"];

/** Estimated USD cost of one call — or a sum of calls — on `model`, from raw token counts. Never stored (CLAUDE.md rule 5). */
export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const pricing = MODEL_PRICING[model] ?? FALLBACK_PRICING;
  return (
    (inputTokens / 1_000_000) * pricing.inputUsdPerMillion +
    (outputTokens / 1_000_000) * pricing.outputUsdPerMillion
  );
}
