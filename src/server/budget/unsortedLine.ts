/**
 * The "I Don't Know" parking line: where a transaction the household can't
 * identify yet goes, so it leaves the Review Queue without being forced into a
 * real category. Plain constants (no Prisma) so the card review's client code
 * can import them too.
 *
 * Two behaviours depend on telling this line apart from a real one:
 *   - the AI is never offered it (ai/adapter.ts) — it already has its own
 *     "uncategorized" answer, and offering both would let it dump uncertain
 *     items here instead of surfacing them for review;
 *   - choosing it never defaults to "Always sort here" (review/CardReview.tsx)
 *     — a standing rule would auto-file every future charge from that merchant
 *     as unknown at rule confidence, hiding it for good.
 *
 * It's identified by its group name, since BudgetLine has no flag for it and a
 * schema change for one line isn't warranted. It is a normal budget line
 * otherwise: planned $0, so anything parked there shows as overspent on the
 * dashboard — intentionally, as a reminder to sort it out.
 */
export const UNSORTED_GROUP_NAME = "Unsorted";
export const UNSORTED_LINE_NAME = "I Don't Know";
