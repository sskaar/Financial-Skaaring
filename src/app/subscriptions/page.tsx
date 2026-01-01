// Subscriptions (docs/DESIGN.md §10.11): recurring charges, when each renews, and what
// they cost per month and per year. Every figure beyond what was entered is derived on read.
import { AlertTriangle, Pause, Play, Trash2, TrendingUp } from "lucide-react";
import { AppNav } from "../AppNav";
import { formatMoneyCents } from "@/server/budget/moneyFlowSeries";
import { formatDateYYYYMMDD } from "@/server/import/dateUtils";
import type { RecurringSuggestion } from "@/server/subscriptions/recurring";
import { intervalLabel, nextRenewalDate } from "@/server/subscriptions/schedule";
import {
  listRecurringSuggestions,
  listSubscriptions,
  todayUtcMidnight,
  type SubscriptionRow,
} from "@/server/subscriptions/subscriptions";
import { deleteSubscriptionAction, dismissRecurringAction, setSubscriptionStatusAction } from "./actions";
import { SubscriptionForm } from "./SubscriptionForm";

// Reads live data, so never prerender at build time.
export const dynamic = "force-dynamic";

/** Dates are UTC midnight (dateUtils convention), so format in UTC or they shift a day. */
function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function renewalCountdown(days: number): string {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

function centsToDollarString(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function SubscriptionItem({ s }: { s: SubscriptionRow }) {
  const paused = s.status === "paused";
  return (
    <li className={`flex flex-col gap-3 px-4 py-3 ${paused ? "opacity-70" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-bold text-ink">{s.name}</span>
          <span className="text-xs text-ink-soft">
            {formatMoneyCents(s.amountCents)} · {intervalLabel(s.intervalMonths)}
            {s.intervalMonths !== 1 && ` · ${formatMoneyCents(s.monthlyCents)} per month`}
          </span>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
          {paused ? (
            <span className="text-sm font-bold text-ink-soft">Paused</span>
          ) : (
            <>
              <span className="text-sm font-bold text-ink">{formatDate(s.nextRenewal)}</span>
              <span className="text-xs text-ink-soft">{renewalCountdown(s.daysUntilRenewal)}</span>
            </>
          )}
        </div>
      </div>

      {s.lastCharge && (
        <span className="text-xs text-ink-soft">
          Last charged {formatDate(s.lastCharge.postedDate)} · {formatMoneyCents(s.lastCharge.amountCents)}
        </span>
      )}
      {s.signals.priceChange && (
        <p className="flex items-center gap-1.5 text-xs font-semibold text-caution" role="status">
          <TrendingUp size={13} strokeWidth={2.5} />
          Price changed: last charge was {formatMoneyCents(s.signals.priceChange.newAmountCents)}, not{" "}
          {formatMoneyCents(s.amountCents)}
        </p>
      )}
      {s.signals.missingCharge && (
        <p className="flex items-center gap-1.5 text-xs font-semibold text-caution" role="status">
          <AlertTriangle size={13} strokeWidth={2.5} />
          No charge found since the expected renewal
        </p>
      )}
      {s.note && <p className="whitespace-pre-line text-xs text-ink-soft">{s.note}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <form action={setSubscriptionStatusAction}>
          <input type="hidden" name="id" value={s.id} />
          <input type="hidden" name="status" value={paused ? "active" : "paused"} />
          <button type="submit" className="btn btn-secondary btn-sm inline-flex items-center gap-1">
            {paused ? <Play size={13} strokeWidth={2} /> : <Pause size={13} strokeWidth={2} />}
            {paused ? "Resume" : "Pause"}
          </button>
        </form>
        <form action={deleteSubscriptionAction}>
          <input type="hidden" name="id" value={s.id} />
          <button type="submit" className="btn btn-secondary btn-sm inline-flex items-center gap-1">
            <Trash2 size={13} strokeWidth={2} />
            Remove
          </button>
        </form>
      </div>

      <details className="text-sm">
        <summary className="cursor-pointer font-semibold text-ink-soft">Edit</summary>
        <div className="pt-3">
          <SubscriptionForm
            existing={{
              id: s.id,
              name: s.name,
              amount: centsToDollarString(s.amountCents),
              intervalMonths: s.intervalMonths,
              nextCharge: formatDateYYYYMMDD(s.nextRenewal),
              matchPattern: s.matchPattern ?? "",
              note: s.note ?? "",
            }}
          />
        </div>
      </details>
    </li>
  );
}

function SuggestionItem({ s, today }: { s: RecurringSuggestion; today: Date }) {
  const next = nextRenewalDate(s.lastChargeDate, s.intervalMonths, today);
  return (
    <li className="flex flex-col gap-3 px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-bold text-ink">{s.name}</span>
          <span className="text-xs text-ink-soft">
            {formatMoneyCents(s.amountCents)} · {intervalLabel(s.intervalMonths)} · {s.chargeCount} charges
          </span>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
          <span className="text-xs text-ink-soft">Last charged</span>
          <span className="text-sm font-bold text-ink">{formatDate(s.lastChargeDate)}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <form action={dismissRecurringAction}>
          <input type="hidden" name="pattern" value={s.pattern} />
          <button type="submit" className="btn btn-secondary btn-sm">
            Not a subscription
          </button>
        </form>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer font-semibold text-accent">Add</summary>
        <div className="pt-3">
          <SubscriptionForm
            initial={{
              name: s.name,
              amount: centsToDollarString(s.amountCents),
              intervalMonths: s.intervalMonths,
              nextCharge: formatDateYYYYMMDD(next),
              matchPattern: s.pattern,
              note: "",
            }}
          />
        </div>
      </details>
    </li>
  );
}

export default async function SubscriptionsPage() {
  const [summary, suggestions] = await Promise.all([listSubscriptions(), listRecurringSuggestions()]);
  const today = todayUtcMidnight();

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 bg-surface px-4 pt-6 pb-28">
      <AppNav active="budget" />
      <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">Subscriptions</h1>

      <section className="card grid grid-cols-2 gap-3 p-5" aria-label="Subscription totals">
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-semibold text-ink-soft">Per Month</span>
          <span className="font-display text-2xl font-extrabold text-ink">{formatMoneyCents(summary.monthlyCents)}</span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-semibold text-ink-soft">Per Year</span>
          <span className="font-display text-2xl font-extrabold text-ink">{formatMoneyCents(summary.yearlyCents)}</span>
        </div>
      </section>

      {summary.rows.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="Subscription list">
          <ul className="card flex flex-col divide-y divide-line overflow-hidden">
            {summary.rows.map((s) => (
              <SubscriptionItem key={s.id} s={s} />
            ))}
          </ul>
        </section>
      )}

      {suggestions.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="Detected recurring charges">
          <h2 className="font-display text-lg font-extrabold text-ink">Detected Recurring Charges</h2>
          <ul className="card flex flex-col divide-y divide-line overflow-hidden">
            {suggestions.map((s) => (
              <SuggestionItem key={s.pattern} s={s} today={today} />
            ))}
          </ul>
        </section>
      )}

      <section className="card flex flex-col gap-3 p-5">
        <h2 className="font-display text-lg font-extrabold text-ink">Add Subscription</h2>
        <SubscriptionForm />
      </section>
    </div>
  );
}
