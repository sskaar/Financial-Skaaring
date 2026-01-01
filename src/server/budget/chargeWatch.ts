/**
 * "Alert if charged again" (docs/DESIGN.md §10.7). The household flags a
 * merchant from the review card's Watch tab — typically a subscription they think
 * they cancelled and want to be sure of — and any later charge from it raises an
 * alert on the dashboard and the Review page until they dismiss it.
 *
 * Matching is by text: a watch's `pattern` is an uppercase fragment that must
 * appear in `Transaction.normalizedDesc`. A fragment, not the whole description,
 * because the same merchant arrives under different descriptors (Cursor showed
 * up as "CURSOR AI POWER" one month and "CURSOR" the next). The default is the
 * first word of the flagged charge, and the household can edit it.
 *
 * Alerts are never stored. An alert is a POSTED DEBIT matching the pattern,
 * dated after max(sinceDate, acknowledgedThrough) — computed on read, so it can't
 * drift out of step with the transactions (same rule as spentCents, §10.2).
 *   - Posted only: a pending charge's date shifts when it posts, which would
 *     re-alert on a charge already dismissed.
 *   - Strictly after the date: day granularity can't tell a same-day second
 *     charge from the flagged charge's own pending-to-posted replacement.
 *   - Any debit, including one excluded from the budget: an excluded charge
 *     still billed the household, which is what the alert is about.
 */
import { z } from "zod";
import { prisma } from "@/server/db";

/** Shortest fragment allowed: anything shorter would match half the statement. */
export const MIN_WATCH_PATTERN_LENGTH = 3;

/** Uppercase, collapse whitespace, trim — the same shape `normalizedDesc` is stored in. */
export function normalizeWatchPattern(raw: string): string {
  return raw.toUpperCase().replace(/\s+/g, " ").trim();
}

/**
 * The watch fragment suggested for a charge: its first word (CURSOR for both
 * "CURSOR" and "CURSOR AI POWER"). Falls back to the whole merchant when the
 * first word is too short to be distinctive on its own.
 */
export function defaultWatchPattern(transaction: {
  merchant: string | null;
  normalizedDesc: string;
}): string {
  const source = normalizeWatchPattern(transaction.merchant ?? transaction.normalizedDesc);
  const firstWord = source.split(" ")[0] ?? "";
  return firstWord.length >= MIN_WATCH_PATTERN_LENGTH ? firstWord : source;
}

export type WatchResult =
  | { ok: true; watchId: string; label: string; pattern: string }
  | { ok: false; error: string };

const WatchInput = z.object({
  transactionId: z.string().trim().min(1),
  /** Omitted = defaultWatchPattern. */
  pattern: z.string().optional(),
});

/**
 * Start watching the merchant of a charge. Idempotent: watching a pattern that is
 * already watched keeps the existing watch (and its dismissals) as it is.
 */
export async function watchCharge(input: unknown): Promise<WatchResult> {
  const parsed = WatchInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Missing transaction." };

  const transaction = await prisma.transaction.findUnique({
    where: { id: parsed.data.transactionId },
    select: { merchant: true, normalizedDesc: true, postedDate: true, amountCents: true },
  });
  if (!transaction) return { ok: false, error: "Transaction not found." };
  if (transaction.amountCents >= 0) {
    return { ok: false, error: "Only a charge can be watched, not a deposit." };
  }

  const pattern = normalizeWatchPattern(parsed.data.pattern ?? defaultWatchPattern(transaction));
  if (pattern.length < MIN_WATCH_PATTERN_LENGTH) {
    return { ok: false, error: `Use at least ${MIN_WATCH_PATTERN_LENGTH} characters, or it would match too much.` };
  }
  if (!transaction.normalizedDesc.includes(pattern)) {
    return { ok: false, error: "That text isn't part of this charge's description." };
  }

  const existing = await prisma.chargeWatch.findUnique({ where: { pattern } });
  if (existing) {
    return { ok: true, watchId: existing.id, label: existing.label, pattern: existing.pattern };
  }
  const watch = await prisma.chargeWatch.create({
    data: { pattern, label: pattern, sinceDate: transaction.postedDate },
  });
  return { ok: true, watchId: watch.id, label: watch.label, pattern: watch.pattern };
}

/** Stop watching. Missing ids are a no-op so a double-tap can't error. */
export async function stopWatching(watchId: string): Promise<void> {
  await prisma.chargeWatch.deleteMany({ where: { id: watchId } });
}

export interface ChargeAlert {
  watchId: string;
  label: string;
  charges: { id: string; postedDate: Date; amountCents: number }[];
}

/** The date after which a charge counts as "again" for this watch. */
function alertCutoff(watch: { sinceDate: Date; acknowledgedThrough: Date | null }): Date {
  return watch.acknowledgedThrough && watch.acknowledgedThrough > watch.sinceDate
    ? watch.acknowledgedThrough
    : watch.sinceDate;
}

async function chargesAfterCutoff(watch: {
  pattern: string;
  sinceDate: Date;
  acknowledgedThrough: Date | null;
}) {
  return prisma.transaction.findMany({
    where: {
      status: "posted",
      amountCents: { lt: 0 },
      normalizedDesc: { contains: watch.pattern },
      postedDate: { gt: alertCutoff(watch) },
    },
    orderBy: { postedDate: "asc" },
    select: { id: true, postedDate: true, amountCents: true },
  });
}

/** Every watch that has been charged again and not yet dismissed. */
export async function listChargeAlerts(): Promise<ChargeAlert[]> {
  const watches = await prisma.chargeWatch.findMany({ orderBy: { createdAt: "asc" } });
  const alerts: ChargeAlert[] = [];
  for (const watch of watches) {
    const charges = await chargesAfterCutoff(watch);
    if (charges.length > 0) alerts.push({ watchId: watch.id, label: watch.label, charges });
  }
  return alerts;
}

/**
 * Dismiss what has been seen: later charges will alert again. The watch itself
 * stays — a "got it" on one charge isn't a decision to stop watching.
 */
export async function acknowledgeChargeAlert(watchId: string): Promise<void> {
  const watch = await prisma.chargeWatch.findUnique({ where: { id: watchId } });
  if (!watch) return;
  const charges = await chargesAfterCutoff(watch);
  const latest = charges[charges.length - 1];
  if (!latest) return;
  await prisma.chargeWatch.update({
    where: { id: watchId },
    data: { acknowledgedThrough: latest.postedDate },
  });
}

/** All watches, for matching against cards and for the Settings list. */
export async function listWatches() {
  return prisma.chargeWatch.findMany({ orderBy: { createdAt: "asc" } });
}

/** The watch (if any) that already covers a charge's description. */
export function findCoveringWatch<T extends { pattern: string }>(
  watches: ReadonlyArray<T>,
  normalizedDesc: string,
): T | undefined {
  return watches.find((w) => normalizedDesc.includes(w.pattern));
}
