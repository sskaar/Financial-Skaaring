/**
 * Receipt extraction — docs/DESIGN.md §8.1 step 2: "send the image to the AI
 * adapter with a structured schema... Validate with Zod. Set status
 * 'extracted'."
 *
 * The Zod validation itself already happened inside
 * src/server/ai/adapter.ts's `extractReceipt` (via `client.messages.parse` +
 * `zodOutputFormat`, same pattern as Phase 3's `categorizeItem`) — this
 * module's own job is the second half of CLAUDE.md golden rule 2: converting
 * the AI's decimal-string money fields into integer cents with our own
 * deterministic parser (src/server/receipts/receiptMoney.ts), never trusting
 * AI arithmetic. It does NOT do line-item categorization (§8.1 step 3) or
 * reconciliation (step 4) — see processReceipt.ts, which orchestrates all of
 * §8.1's steps in order.
 */
import { prisma } from "@/server/db";
import { realAiAdapter, isFailedExtraction, type AiAdapter } from "@/server/ai/adapter";
import { readReceiptImage } from "./storage";
import { parseReceiptMoneyToCents } from "./receiptMoney";

/**
 * Parses the purchase date exactly as printed on the receipt (verbatim
 * digits/separators — see ReceiptExtractionSchema.purchaseDate's
 * description) into a UTC-midnight Date, matching how
 * src/server/import/dateUtils.ts represents calendar days elsewhere in this
 * app. Returns null for anything illegible/malformed rather than throwing —
 * the AI's output is untrusted external input (CLAUDE.md golden rule 6), and
 * an unreadable purchase date should just leave `Receipt.purchaseDate` null
 * (reconciliation then can't date-match this receipt, and it surfaces in the
 * Review Queue as unmatched — see reconciliation.ts).
 *
 * Deliberately does NOT ask the model to convert a 2-digit year itself
 * (found via live testing against a real receipt: the model correctly read
 * "03/06/26" off the printed receipt but then guessed the wrong century when
 * asked to produce an ISO date, returning 2023 instead of 2026). Century
 * resolution for a 2-digit year is instead done here, deterministically,
 * the same "don't trust AI arithmetic — do it ourselves" principle already
 * applied to money (receiptMoney.ts). This app is realistically only ever
 * used with receipts from the 2020s onward, so a bare 2-digit year is always
 * read as 20YY — there is no plausible real-world receipt this app would
 * process where "26" should mean 1926.
 */
function parsePurchaseDate(raw: string | null): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();

  // MM/DD/YY or MM/DD/YYYY (also accepts single-digit month/day, and "-" as
  // a separator) — the common printed-receipt format, and what prompted this
  // parser's 2-digit-year handling in the first place.
  const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(trimmed);
  if (slashMatch) {
    const month = Number(slashMatch[1]);
    const day = Number(slashMatch[2]);
    const rawYear = slashMatch[3];
    const year = rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
    return toUtcDateOrNull(year, month, day);
  }

  // YYYY-MM-DD — kept as a fallback in case a receipt prints ISO-style, or
  // the model returns it despite the schema no longer asking for it.
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) {
    return toUtcDateOrNull(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  return null;
}

/** Builds a UTC-midnight Date and validates the components round-trip (rejects e.g. month=13, day=32). */
function toUtcDateOrNull(year: number, month: number, day: number): Date | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export interface ExtractReceiptDataResult {
  receipt: Awaited<ReturnType<typeof prisma.receipt.update>>;
  lineItems: Awaited<ReturnType<typeof prisma.receiptLineItem.create>>[];
}

/**
 * Runs §8.1 step 2 for one Receipt: calls the AI adapter, parses every money
 * field, creates the ReceiptLineItem rows, and updates the Receipt's
 * merchant/purchaseDate/subtotal/tax/tip/total + status.
 *
 * On a failed/refused extraction (src/server/ai/adapter.ts's
 * `isFailedExtraction`), the Receipt is left exactly as it was
 * (status stays `"unprocessed"`, no line items created) and this returns
 * `null` — a state a human can act on (re-upload, or wait and retry) rather
 * than a thrown error that would crash the upload request.
 */
export async function extractReceiptData(
  receiptId: string,
  aiAdapter: AiAdapter = realAiAdapter,
): Promise<ExtractReceiptDataResult | null> {
  const receipt = await prisma.receipt.findUniqueOrThrow({ where: { id: receiptId } });
  const { data, contentType } = await readReceiptImage(receipt.imagePath);

  const extraction = await aiAdapter.extractReceipt(data, contentType);

  if (isFailedExtraction(extraction)) {
    console.error(
      `[receipts:extraction] receipt ${receiptId}: AI extraction returned no usable data ` +
        `(refusal/failure/empty) — leaving status "unprocessed" for manual retry`,
    );
    return null;
  }

  const subtotalCents = parseReceiptMoneyToCents(extraction.subtotal);
  const taxCents = parseReceiptMoneyToCents(extraction.tax);
  const tipCents = parseReceiptMoneyToCents(extraction.tip);
  const totalCents = parseReceiptMoneyToCents(extraction.total);
  const purchaseDate = parsePurchaseDate(extraction.purchaseDate);

  const lineItems = [];
  for (const item of extraction.lineItems) {
    // lineTotal is a required (non-nullable) field on the schema, but the AI's
    // output is still untrusted external input — defend with `?? 0` rather
    // than letting a single unparseable string throw and abandon the whole
    // receipt partway through creating its line items.
    const lineTotalCents = parseReceiptMoneyToCents(item.lineTotal) ?? 0;
    const unitPriceCents = parseReceiptMoneyToCents(item.unitPrice);

    const created = await prisma.receiptLineItem.create({
      data: {
        receiptId,
        name: item.name,
        quantity: item.quantity,
        unitPriceCents,
        lineTotalCents,
      },
    });
    lineItems.push(created);
  }

  const updatedReceipt = await prisma.receipt.update({
    where: { id: receiptId },
    data: {
      merchant: extraction.merchant,
      purchaseDate,
      subtotalCents,
      taxCents,
      tipCents,
      totalCents,
      status: "extracted",
    },
  });

  return { receipt: updatedReceipt, lineItems };
}
