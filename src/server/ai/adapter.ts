/**
 * AI provider adapter (docs/DESIGN.md §11.1). All AI calls go through this
 * file and return Zod-validated objects — no raw model output ever touches
 * business logic (CLAUDE.md golden rule 6).
 *
 * Phase 3 implemented the `categorizeItem` half of the §11.1 AiAdapter
 * interface (docs/DESIGN.md §9's categorization engine) — untouched below.
 * Phase 4 adds the other half, `extractReceipt` (docs/DESIGN.md §8's receipt
 * vision pipeline): a vision call + structured output that reads a
 * photographed receipt into merchant/line-items/subtotal/tax/tip/total.
 *
 * CLAUDE.md golden rule 2 (money is always integer cents, never AI
 * arithmetic): every money field in `ReceiptExtraction` is a decimal STRING
 * exactly as printed on the receipt (e.g. `"12.99"`), or `null` if that field
 * isn't visible. Converting those strings to integer cents is deliberately
 * NOT this file's job — it happens in
 * src/server/receipts/extraction.ts via src/server/receipts/receiptMoney.ts's
 * own deterministic parser (mirroring src/server/import/money.ts), so the
 * model's own arithmetic never becomes the source of truth for a money
 * value.
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { prisma } from "@/server/db";
import { recordAiUsage } from "@/server/ai/usageStats";
import { latestBudgetMonthId } from "@/server/budget/latestMonth";
import { UNSORTED_GROUP_NAME } from "@/server/budget/unsortedLine";
import { CATEGORIZE_MODEL, RECEIPT_VISION_MODEL, estimateCostUsd } from "@/server/ai/models";

// Which model runs which job, and what each costs, lives in ./models.ts: the
// usage log and /settings read the same numbers.

/**
 * One entry in the two-level valid-choice union the categorization engine
 * (and the AI) may pick from — see the Phase 3 design note: every
 * ItemCategory (which implies its own BudgetLine) plus every BudgetLine
 * directly (for items — Rent, Electric, a subscription, a sinking fund —
 * with no applicable fine-grained category).
 */
export interface ValidCategoryChoice {
  /** Stable string the AI returns; also used as the Zod enum member. */
  key: string;
  /** Human-readable label shown to the AI for context (group / line[/ category]). */
  label: string;
  itemCategoryId: string | null;
  budgetLineId: string;
}

export interface CategorizeInput {
  /** The item's text — merchant/description (transactions) or item name (line items). Never the whole transaction history or budget (§11.2 privacy rule). */
  itemText: string;
  /** The current valid choices, queried fresh from the DB by the caller — never hardcoded. */
  validChoices: ValidCategoryChoice[];
}

export interface CategorizeResult {
  /** Both null when the AI could not confidently place the item ("uncategorized"). */
  itemCategoryId: string | null;
  budgetLineId: string | null;
  /** The AI's own confidence, 0..1, UNCLAMPED — the categorization engine (not this adapter) clamps to the §9.1 step 3 ceiling. */
  confidence: number;
}

export interface AiAdapter {
  categorizeItem(input: CategorizeInput): Promise<CategorizeResult>;
  extractReceipt(image: Buffer, mime: string): Promise<ReceiptExtraction>;
}

const UNCATEGORIZED = "uncategorized" as const;

// ---------------------------------------------------------------------------
// extractReceipt (docs/DESIGN.md §8.1 step 2 / §11.1)
// ---------------------------------------------------------------------------

/** One line item as read off the receipt — money fields are decimal STRINGS, never AI-computed cents (see file header). */
const ReceiptExtractionLineItemSchema = z.object({
  name: z.string().describe("The item name/description exactly as printed on the receipt."),
  quantity: z
    .number()
    .describe("Quantity purchased, e.g. 1, 2, or 1.5 for a weighed item. Default to 1 if not shown."),
  unitPrice: z
    .string()
    .nullable()
    .describe(
      'Unit price as a plain decimal string exactly as printed (e.g. "3.99"), or null if no unit price is shown separately from the line total.',
    ),
  lineTotal: z
    .string()
    .describe(
      'This line item\'s total price as a plain decimal string exactly as printed (e.g. "12.99"). Read it directly off the receipt — do not compute it yourself.',
    ),
});

/** Zod-validated shape of one receipt's vision extraction (docs/DESIGN.md §8.1 step 2). */
export const ReceiptExtractionSchema = z.object({
  merchant: z.string().nullable().describe("The store/merchant name as printed, or null if illegible."),
  purchaseDate: z
    .string()
    .nullable()
    .describe(
      "The purchase date EXACTLY as printed on the receipt (e.g. \"03/06/26\" or \"3/6/2026\"), " +
        "verbatim digits and separators, or null if illegible. Do NOT convert or reformat it, and do " +
        "NOT expand a 2-digit year yourself (e.g. leave \"26\" as \"26\", never guess \"2026\" or " +
        "\"1926\") — a 2-digit year is genuinely ambiguous from the image alone and is resolved " +
        "deterministically downstream, not by you.",
    ),
  lineItems: z.array(ReceiptExtractionLineItemSchema),
  subtotal: z
    .string()
    .nullable()
    .describe('Subtotal (before tax/tip) as a decimal string, e.g. "45.67", or null if not printed separately.'),
  tax: z.string().nullable().describe("Tax amount as a decimal string, or null if there is no tax line."),
  tip: z
    .string()
    .nullable()
    .describe("Tip amount as a decimal string, or null if there is no tip line (most grocery receipts have none)."),
  total: z
    .string()
    .nullable()
    .describe("The final total amount charged, as a decimal string, or null if illegible."),
});
export type ReceiptExtraction = z.infer<typeof ReceiptExtractionSchema>;

/**
 * The sentinel "nothing usable came back" extraction — returned by
 * `realAiAdapter.extractReceipt` on a refusal, a schema-validation failure
 * (`parsed_output === null`), or a thrown API error, mirroring
 * `categorizeItem`'s graceful-degradation sentinel
 * (`{itemCategoryId: null, budgetLineId: null, confidence: 0}`) rather than
 * throwing. `extractReceipt`'s §11.1 interface signature returns
 * `Promise<ReceiptExtraction>` (not nullable), so a neutral, structurally
 * valid value stands in for "failed" instead of `null`/an exception.
 *
 * `isFailedExtraction` below is the single, shared definition of what
 * "failed" means for this sentinel — used identically by
 * src/server/receipts/extraction.ts (to decide whether to advance the
 * Receipt to `"extracted"`) and by every test that simulates a refusal via a
 * fake adapter, so the two can never drift apart.
 */
export const EMPTY_RECEIPT_EXTRACTION: ReceiptExtraction = {
  merchant: null,
  purchaseDate: null,
  lineItems: [],
  subtotal: null,
  tax: null,
  tip: null,
  total: null,
};

/**
 * True when an extraction carries no usable data at all — no line items AND
 * no total. A genuine receipt for an actual purchase always has at least one
 * line item or a readable total; this exact combination is therefore an
 * unambiguous "the AI call failed/refused/returned garbage" signal, not a
 * legitimate empty receipt.
 */
export function isFailedExtraction(extraction: ReceiptExtraction): boolean {
  return extraction.lineItems.length === 0 && extraction.total === null;
}

type SupportedImageMediaType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";
const SUPPORTED_IMAGE_MEDIA_TYPES: readonly SupportedImageMediaType[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
];
function isSupportedImageMediaType(mime: string): mime is SupportedImageMediaType {
  return (SUPPORTED_IMAGE_MEDIA_TYPES as readonly string[]).includes(mime);
}

/**
 * Builds the two-level union of valid categorization choices fresh from the
 * DB on every call (never hardcoded, per §11.1: "the current list of valid
 * ItemCategories + their budget lines").
 */
export async function buildValidCategoryChoices(): Promise<ValidCategoryChoice[]> {
  // Budget lines are scoped to the latest month: every month owns a copy of
  // each line, so unscoped the model would be offered "Phone" once per month.
  const budgetMonthId = await latestBudgetMonthId();
  const [itemCategories, budgetLines] = await Promise.all([
    prisma.itemCategory.findMany({
      include: { budgetLine: { include: { group: true } } },
    }),
    prisma.budgetLine.findMany({
      // The "I Don't Know" line is never offered to the AI (see unsortedLine.ts).
      where: budgetMonthId
        ? { group: { budgetMonthId, name: { not: UNSORTED_GROUP_NAME } } }
        : { id: "" },
      include: { group: true },
    }),
  ]);

  const choices: ValidCategoryChoice[] = [];
  for (const itemCategory of itemCategories) {
    choices.push({
      key: `item_category:${itemCategory.id}`,
      label: `${itemCategory.budgetLine.group.name} / ${itemCategory.budgetLine.name} / ${itemCategory.name}`,
      itemCategoryId: itemCategory.id,
      budgetLineId: itemCategory.budgetLineId,
    });
  }
  for (const budgetLine of budgetLines) {
    choices.push({
      key: `budget_line:${budgetLine.id}`,
      label: `${budgetLine.group.name} / ${budgetLine.name}`,
      itemCategoryId: null,
      budgetLineId: budgetLine.id,
    });
  }
  return choices;
}

let cachedClient: Anthropic | undefined;
/** Lazy singleton — never constructed (and so never requires ANTHROPIC_API_KEY) unless the AI fallback path actually runs. */
function getClient(): Anthropic {
  if (!cachedClient) {
    cachedClient = new Anthropic();
  }
  return cachedClient;
}

/**
 * The real Anthropic-backed AiAdapter. `categorize.ts` accepts an AiAdapter
 * as an injectable parameter (defaulting to this one) so tests can
 * substitute a fake and never hit the network (CLAUDE.md's non-negotiable
 * "tests must never call the real Anthropic API").
 */
export const realAiAdapter: AiAdapter = {
  async categorizeItem({ itemText, validChoices }) {
    if (validChoices.length === 0) {
      // Nothing to choose from (e.g. an empty budget) — genuinely uncategorized.
      return { itemCategoryId: null, budgetLineId: null, confidence: 0 };
    }

    const enumValues = [UNCATEGORIZED, ...validChoices.map((c) => c.key)] as [
      string,
      ...string[],
    ];
    const CategorizeSchema = z.object({
      choice: z
        .enum(enumValues)
        .describe(
          "The single best-matching choice key from the provided list, or \"uncategorized\" if none apply.",
        ),
      confidence: z.number().min(0).max(1).describe("Your confidence in this choice, 0.0-1.0."),
    });

    const choiceList = validChoices.map((c) => `- ${c.key}: ${c.label}`).join("\n");
    const promptText = [
      "Categorize the following purchase/transaction item into exactly one of the listed",
      'budget categories, or "uncategorized" if none genuinely apply.',
      "",
      `Item: ${itemText}`,
      "",
      "Valid choices (key: description):",
      choiceList,
    ].join("\n");

    let response;
    try {
      response = await getClient().messages.parse({
        model: CATEGORIZE_MODEL,
        max_tokens: 256,
        // A one-line classification into a fixed list needs no reasoning, so
        // thinking is switched off (allowed on Haiku 5.5 at effort "high" or
        // below) rather than left adaptive: the reply stays at the ~40 output
        // tokens the answer needs, well inside max_tokens.
        thinking: { type: "disabled" },
        output_config: { format: zodOutputFormat(CategorizeSchema), effort: "low" },
        messages: [{ role: "user", content: promptText }],
      });
    } catch (err) {
      // A single bad/failed AI call must not abort categorizing the rest of
      // a batch (§11.1 guidance) — treat it as an AI-fallback failure.
      console.error("[ai:categorizeItem] Anthropic API call failed:", err);
      return { itemCategoryId: null, budgetLineId: null, confidence: 0 };
    }

    logUsage(CATEGORIZE_MODEL, response.usage.input_tokens, response.usage.output_tokens);

    // Never trust AI output shape: check for refusal, then for a null
    // parsed_output (parsing/validation failure), before reading anything.
    if (response.stop_reason === "refusal" || response.parsed_output === null) {
      return { itemCategoryId: null, budgetLineId: null, confidence: 0 };
    }

    const { choice, confidence } = response.parsed_output;
    if (choice === UNCATEGORIZED) {
      return { itemCategoryId: null, budgetLineId: null, confidence };
    }

    const chosen = validChoices.find((c) => c.key === choice);
    if (!chosen) {
      // Structurally shouldn't happen (the Zod enum only contains valid
      // keys) — defend anyway rather than trust it.
      return { itemCategoryId: null, budgetLineId: null, confidence: 0 };
    }

    return { itemCategoryId: chosen.itemCategoryId, budgetLineId: chosen.budgetLineId, confidence };
  },

  async extractReceipt(image, mime) {
    if (!isSupportedImageMediaType(mime)) {
      console.error(`[ai:extractReceipt] unsupported image mime type: ${JSON.stringify(mime)}`);
      return EMPTY_RECEIPT_EXTRACTION;
    }

    const promptText = [
      "Read this photographed store receipt and extract its contents exactly as printed.",
      "",
      "For every money amount (unitPrice, lineTotal, subtotal, tax, tip, total): return a plain",
      'decimal string exactly as printed (e.g. "12.99"), with no currency symbol. Do not compute,',
      "round, or infer any amount — read each one directly off the receipt. If a field is not",
      "present on this receipt (e.g. many receipts have no tip line), return null for it.",
      "",
      "List every line item on the receipt, in the order printed, with its name, quantity",
      "(default 1 if not shown), unit price (or null), and line total.",
      "",
      "For the purchase date: report it verbatim exactly as printed (same digits, same separators).",
      "Do not reformat it and do not expand a 2-digit year yourself.",
    ].join("\n");

    let response;
    try {
      response = await getClient().messages.parse({
        model: RECEIPT_VISION_MODEL,
        max_tokens: 4096,
        // Higher effort than categorizeItem's "low" — reading a real,
        // possibly blurry/skewed multi-item photo is a harder task than a
        // one-line merchant classification. `thinking` is deliberately left
        // unset (adaptive default), not disabled.
        output_config: { format: zodOutputFormat(ReceiptExtractionSchema), effort: "medium" },
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: { type: "base64", media_type: mime, data: image.toString("base64") },
              },
              { type: "text", text: promptText },
            ],
          },
        ],
      });
    } catch (err) {
      // A failed AI call must not crash the upload request (§11.1/processReceipt
      // graceful-degradation philosophy) — treat it the same as a refusal.
      console.error("[ai:extractReceipt] Anthropic API call failed:", err);
      return EMPTY_RECEIPT_EXTRACTION;
    }

    logExtractReceiptUsage(response.usage.input_tokens, response.usage.output_tokens);

    // Never trust AI output shape: check for refusal, then for a null
    // parsed_output (parsing/validation failure), before reading anything —
    // exactly like categorizeItem above.
    if (response.stop_reason === "refusal" || response.parsed_output === null) {
      return EMPTY_RECEIPT_EXTRACTION;
    }

    return response.parsed_output;
  },
};

// Phase 3's original categorizeItem usage logger — left byte-for-byte as it
// was (including its hardcoded "categorizeItem" label) rather than
// generalized, per this codebase's rule that Phase-3-complete code is not to
// be touched by Phase 4. extractReceipt gets its own logger below instead of
// sharing this one.
function logUsage(model: string, inputTokens: number, outputTokens: number): void {
  const estimatedCostUsd = estimateCostUsd(model, inputTokens, outputTokens);
  console.log(
    `[ai:categorizeItem] model=${model} input_tokens=${inputTokens} ` +
      `output_tokens=${outputTokens} estimated_cost_usd=${estimatedCostUsd.toFixed(6)}`,
  );
  // Fire-and-forget: recordAiUsage swallows its own errors, and we
  // deliberately don't await it here so a slow/broken usage-log write never
  // adds latency to (or fails) the user-facing AI call.
  void recordAiUsage("categorizeItem", model, inputTokens, outputTokens);
}

/**
 * extractReceipt's own token-usage/cost-visibility logger (docs/DESIGN.md
 * §11.1: "Log token usage per call for cost visibility (same pattern as
 * categorizeItem)"). Deliberately a separate function rather than a shared,
 * label-parameterized `logUsage` so Phase 3's `categorizeItem` and its
 * existing `logUsage` call site stay completely untouched.
 */
function logExtractReceiptUsage(inputTokens: number, outputTokens: number): void {
  const estimatedCostUsd = estimateCostUsd(RECEIPT_VISION_MODEL, inputTokens, outputTokens);
  console.log(
    `[ai:extractReceipt] model=${RECEIPT_VISION_MODEL} input_tokens=${inputTokens} ` +
      `output_tokens=${outputTokens} estimated_cost_usd=${estimatedCostUsd.toFixed(6)}`,
  );
  // Fire-and-forget: recordAiUsage swallows its own errors, and we
  // deliberately don't await it here so a slow/broken usage-log write never
  // adds latency to (or fails) the user-facing AI call.
  void recordAiUsage("extractReceipt", RECEIPT_VISION_MODEL, inputTokens, outputTokens);
}
