/**
 * Subscriptions tracker (docs/DESIGN.md §10.11): create, edit, pause and list the
 * household's recurring charges. Everything shown beyond what was typed in (next
 * renewal, monthly equivalent, yearly total, last real charge) is derived on read.
 */
import { z } from "zod";
import { prisma } from "@/server/db";
import { normalizeWatchPattern, MIN_WATCH_PATTERN_LENGTH } from "@/server/budget/chargeWatch";
import { parseDollarsToCents } from "@/server/budget/plannedAmount";
import { PLACEHOLDER_ACCOUNT_NAME, PLACEHOLDER_PROVENANCE } from "@/server/budget/placeholders";
import { DEPOSIT_PROVENANCE } from "@/server/categorization/deposits";
import { TRANSFER_PROVENANCE } from "@/server/categorization/transfers";
import { currentDateInChicago } from "@/server/import/dateUtils";
import { detectRecurring, subscriptionSignals, type RecurringSuggestion, type SubscriptionSignals } from "./recurring";
import { daysUntil, monthlyEquivalentCents, nextRenewalDate, yearlyCents } from "./schedule";

const ALLOWED_INTERVALS = [1, 3, 6, 12] as const;

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

export const SubscriptionInput = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(80),
  amountCents: z.number().int("Amount must be a whole number of cents.").min(1, "Enter an amount.").max(100_000_00),
  intervalMonths: z.number().refine((n) => (ALLOWED_INTERVALS as readonly number[]).includes(n), "Choose how often it renews."),
  anchorDate: z.date(),
  matchPattern: z.preprocess(emptyToUndefined, z.string().trim().max(60).optional()),
  note: z.preprocess(emptyToUndefined, z.string().trim().max(500).optional()),
});
export type SubscriptionInput = z.infer<typeof SubscriptionInput>;

export type SubscriptionResult = { ok: true; id: string } | { ok: false; error: string };

/** Today in America/Chicago as a UTC-midnight date, the convention every date window here uses. */
export function todayUtcMidnight(now: Date = new Date()): Date {
  const { year, month, day } = currentDateInChicago(now);
  return new Date(Date.UTC(year, month - 1, day));
}

/** A date input's "YYYY-MM-DD" as UTC midnight, or null when it is not a real calendar day. */
export function parseIsoDate(raw: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

/** Turns the form's text fields into validated input. Returns a message instead of throwing. */
export function parseSubscriptionForm(raw: {
  name: unknown;
  amount: unknown;
  intervalMonths: unknown;
  nextCharge: unknown;
  matchPattern: unknown;
  note: unknown;
}): { ok: true; data: SubscriptionInput } | { ok: false; error: string } {
  let amountCents: number;
  try {
    amountCents = parseDollarsToCents(String(raw.amount ?? ""));
  } catch {
    return { ok: false, error: "Enter the amount as dollars, like 59.99." };
  }
  const anchorDate = parseIsoDate(String(raw.nextCharge ?? ""));
  if (!anchorDate) return { ok: false, error: "Choose the date of the next charge." };
  const parsed = SubscriptionInput.safeParse({
    name: raw.name,
    amountCents,
    intervalMonths: Number(raw.intervalMonths),
    anchorDate,
    matchPattern: raw.matchPattern,
    note: raw.note,
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  if (parsed.data.matchPattern !== undefined) {
    const pattern = normalizeWatchPattern(parsed.data.matchPattern);
    if (pattern.length < MIN_WATCH_PATTERN_LENGTH) {
      return { ok: false, error: `Use at least ${MIN_WATCH_PATTERN_LENGTH} characters for the statement text.` };
    }
    parsed.data.matchPattern = pattern;
  }
  return { ok: true, data: parsed.data };
}

function toRow(data: SubscriptionInput) {
  return {
    name: data.name,
    amountCents: data.amountCents,
    intervalMonths: data.intervalMonths,
    anchorDate: data.anchorDate,
    matchPattern: data.matchPattern ?? null,
    note: data.note ?? null,
  };
}

export async function createSubscription(input: unknown): Promise<SubscriptionResult> {
  const parsed = SubscriptionInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const row = await prisma.subscription.create({ data: toRow(parsed.data) });
  return { ok: true, id: row.id };
}

export async function updateSubscription(id: string, input: unknown): Promise<SubscriptionResult> {
  const parsed = SubscriptionInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const existing = await prisma.subscription.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "That subscription no longer exists." };
  await prisma.subscription.update({ where: { id }, data: toRow(parsed.data) });
  return { ok: true, id };
}

export async function setSubscriptionStatus(id: string, status: "active" | "paused"): Promise<void> {
  await prisma.subscription.updateMany({ where: { id }, data: { status } });
}

/** Cancelling removes the record; missing ids are a no-op so a double-tap cannot error. */
export async function deleteSubscription(id: string): Promise<void> {
  await prisma.subscription.deleteMany({ where: { id } });
}

export interface SubscriptionRow {
  id: string;
  name: string;
  amountCents: number;
  intervalMonths: number;
  anchorDate: Date;
  status: "active" | "paused";
  matchPattern: string | null;
  note: string | null;
  nextRenewal: Date;
  daysUntilRenewal: number;
  monthlyCents: number;
  yearlyCents: number;
  lastCharge: { postedDate: Date; amountCents: number } | null;
  /** Derived on read; only for active subscriptions with statement text to match. */
  signals: SubscriptionSignals;
}

export interface SubscriptionSummary {
  rows: SubscriptionRow[];
  /** Active subscriptions only. */
  monthlyCents: number;
  yearlyCents: number;
}

/** Active subscriptions by soonest renewal, then paused ones. */
export async function listSubscriptions(now: Date = new Date()): Promise<SubscriptionSummary> {
  const today = todayUtcMidnight(now);
  const stored = await prisma.subscription.findMany();

  const rows: SubscriptionRow[] = [];
  for (const s of stored) {
    const nextRenewal = nextRenewalDate(s.anchorDate, s.intervalMonths, today);
    const last = s.matchPattern
      ? await prisma.transaction.findFirst({
          where: { status: "posted", amountCents: { lt: 0 }, normalizedDesc: { contains: s.matchPattern } },
          orderBy: { postedDate: "desc" },
          select: { postedDate: true, amountCents: true },
        })
      : null;
    const lastCharge = last ? { postedDate: last.postedDate, amountCents: Math.abs(last.amountCents) } : null;
    const active = s.status !== "paused";
    rows.push({
      id: s.id,
      name: s.name,
      amountCents: s.amountCents,
      intervalMonths: s.intervalMonths,
      anchorDate: s.anchorDate,
      status: s.status === "paused" ? "paused" : "active",
      matchPattern: s.matchPattern,
      note: s.note,
      nextRenewal,
      daysUntilRenewal: daysUntil(nextRenewal, today),
      monthlyCents: monthlyEquivalentCents(s.amountCents, s.intervalMonths),
      yearlyCents: yearlyCents(s.amountCents, s.intervalMonths),
      lastCharge,
      signals:
        active && s.matchPattern
          ? subscriptionSignals(s, lastCharge, today)
          : { priceChange: null, missingCharge: false },
    });
  }

  rows.sort((a, b) => {
    if (a.status !== b.status) return a.status === "active" ? -1 : 1;
    return a.nextRenewal.getTime() - b.nextRenewal.getTime() || a.name.localeCompare(b.name);
  });

  const active = rows.filter((r) => r.status === "active");
  return {
    rows,
    monthlyCents: active.reduce((sum, r) => sum + r.monthlyCents, 0),
    yearlyCents: active.reduce((sum, r) => sum + r.yearlyCents, 0),
  };
}

/** How far back detection reads: enough for two yearly charges plus slack. */
const DETECTION_LOOKBACK_DAYS = 800;

/** Recurring charges found in posted history that are not tracked or dismissed (§10.13). */
export async function listRecurringSuggestions(now: Date = new Date()): Promise<RecurringSuggestion[]> {
  const today = todayUtcMidnight(now);
  const since = new Date(today.getTime() - DETECTION_LOOKBACK_DAYS * 86_400_000);
  const [rows, tracked, dismissed] = await Promise.all([
    prisma.transaction.findMany({
      where: {
        status: "posted",
        amountCents: { lt: 0 },
        excludedFromBudget: false,
        postedDate: { gte: since },
        account: { name: { not: PLACEHOLDER_ACCOUNT_NAME } },
        OR: [
          { categorizedBy: null },
          { categorizedBy: { notIn: [DEPOSIT_PROVENANCE, TRANSFER_PROVENANCE, PLACEHOLDER_PROVENANCE] } },
        ],
      },
      select: { normalizedDesc: true, merchant: true, postedDate: true, amountCents: true },
    }),
    prisma.subscription.findMany({ select: { name: true, matchPattern: true } }),
    prisma.recurringDismissal.findMany({ select: { pattern: true } }),
  ]);
  return detectRecurring(
    rows.map((r) => ({ ...r, amountCents: Math.abs(r.amountCents) })),
    { today, tracked, dismissed: new Set(dismissed.map((d) => d.pattern)) },
  );
}

/** "Not a subscription": the detector stops suggesting this statement text. Idempotent. */
export async function dismissRecurring(pattern: string): Promise<void> {
  const value = pattern.trim().toUpperCase();
  if (value.length === 0) return;
  await prisma.recurringDismissal.upsert({ where: { pattern: value }, create: { pattern: value }, update: {} });
}

/** Active renewals due within `withinDays` (default 30), soonest first. */
export async function listUpcomingRenewals(withinDays = 30, now: Date = new Date()): Promise<SubscriptionRow[]> {
  const { rows } = await listSubscriptions(now);
  return rows.filter((r) => r.status === "active" && r.daysUntilRenewal <= withinDays);
}
