"use client";

/**
 * The home page's income calendar (docs/DESIGN.md §10.3): a month grid where you
 * tap a day to record pay that arrived then. It replaces a per-row form.
 *
 * Tapping a day opens a panel for it with:
 *   - what was received that day (each with Undo, or Remove for extra income);
 *   - what was only EXPECTED that day, so a planned paycheck is easy to spot;
 *   - an "Add income" form. The choices are the month's planned paychecks that
 *     haven't arrived yet (the nearest one to the tapped day is pre-selected,
 *     with its expected amount filled in), or "Something else" for pay that
 *     wasn't in the plan — a bonus, a third paycheck — which becomes an extra
 *     income row that is not carried into next month.
 *
 * The planned paychecks and the "Looks like it arrived" deposit suggestions come
 * from the server unchanged; this is only the way to enter what the app can't see.
 *
 * Dates are plain "YYYY-MM-DD" strings (the stored dates are UTC midnight), so
 * nothing here shifts a day across a timezone.
 */
import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import {
  addExtraIncomeAction,
  clearIncomeReceivedAction,
  deleteExtraIncomeAction,
  recordIncomeReceivedAction,
} from "./actions";
import { DollarInput } from "./DollarInput";

export interface CalendarIncome {
  id: string;
  source: string;
  expectedCents: number;
  /** "YYYY-MM-DD" or null. */
  expectedDate: string | null;
  actualCents: number | null;
  /** "YYYY-MM-DD" or null. */
  receivedDate: string | null;
  isExtra: boolean;
}

const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];
const EXTRA = "__extra";

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function isoFor(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

// Display only (UI edge) — stored values are always integer cents.
function formatMoney(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** Integer-only cents -> "1700.00" for a money input (no floats on money). */
function dollarsInputValue(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function dayLabel(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

export function IncomeCalendar({
  budgetMonthId,
  year,
  month,
  todayIso,
  incomes,
}: {
  budgetMonthId: string;
  year: number;
  month: number;
  todayIso: string;
  incomes: CalendarIncome[];
}) {
  const [selected, setSelected] = useState<string | null>(null);

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const leadingBlanks = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();

  const receivedOn = (iso: string) => incomes.filter((i) => i.actualCents !== null && i.receivedDate === iso);
  const expectedOn = (iso: string) => incomes.filter((i) => i.actualCents === null && i.expectedDate === iso);

  return (
    <div className="flex flex-col gap-3" data-testid="income-calendar">
      <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold uppercase text-ink-soft" aria-hidden="true">
        {WEEKDAYS.map((w, i) => (
          <span key={i}>{w}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: leadingBlanks }, (_, i) => (
          <span key={`blank-${i}`} />
        ))}
        {Array.from({ length: daysInMonth }, (_, i) => {
          const day = i + 1;
          const iso = isoFor(year, month, day);
          const received = receivedOn(iso);
          const expected = expectedOn(iso);
          const isSelected = selected === iso;
          const summary = [
            received.length > 0 ? `${received.length} received` : null,
            expected.length > 0 ? `${expected.length} expected` : null,
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <button
              key={iso}
              type="button"
              onClick={() => setSelected(isSelected ? null : iso)}
              aria-pressed={isSelected}
              data-demo-keep // a day of the month, not a figure
              aria-label={`${dayLabel(iso)}${summary ? `, ${summary}` : ""}`}
              className={`relative flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl border-2 text-sm font-semibold tabular-nums transition-colors ${
                isSelected
                  ? "border-accent bg-accent text-on-accent"
                  : iso === todayIso
                    ? "border-accent bg-card text-ink"
                    : "border-transparent bg-surface-2 text-ink hover:border-line-strong"
              }`}
            >
              {day}
              <span className="flex h-1.5 items-center gap-0.5" aria-hidden="true">
                {received.slice(0, 3).map((r) => (
                  <span key={r.id} className={`h-1.5 w-1.5 rounded-full ${isSelected ? "bg-on-accent" : "bg-good"}`} />
                ))}
                {expected.slice(0, 3).map((e) => (
                  <span
                    key={e.id}
                    className={`h-1.5 w-1.5 rounded-full border ${isSelected ? "border-on-accent" : "border-accent"}`}
                  />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      <p className="flex items-center gap-3 text-xs text-ink-soft">
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-good" /> received
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full border border-accent" /> expected
        </span>
        <span>Tap a day to add income.</span>
      </p>

      {selected && (
        <section className="flex flex-col gap-3 rounded-2xl border-2 border-line bg-surface p-4" aria-label={`Income for ${dayLabel(selected)}`}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-base font-extrabold text-ink">{dayLabel(selected)}</h3>
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-ink-soft underline"
            >
              <ChevronLeft size={12} strokeWidth={2.5} /> Close
            </button>
          </div>

          {receivedOn(selected).length > 0 && (
            <ul className="flex flex-col gap-2">
              {receivedOn(selected).map((income) => (
                <li key={income.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="flex flex-col">
                    <span className="font-medium text-ink">{income.source}</span>
                    <span className="text-xs tabular-nums text-good-dark">
                      {formatMoney(income.actualCents ?? 0)} received{income.isExtra ? " · extra" : ""}
                    </span>
                  </span>
                  <form action={income.isExtra ? deleteExtraIncomeAction : clearIncomeReceivedAction}>
                    <input type="hidden" name="incomeId" value={income.id} />
                    <button type="submit" className="btn btn-secondary btn-sm">
                      {income.isExtra ? "Remove" : "Undo"}
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          )}

          {expectedOn(selected).length > 0 && (
            <ul className="flex flex-col gap-1 text-xs text-ink-soft">
              {expectedOn(selected).map((income) => (
                <li key={income.id} className="tabular-nums">
                  Expected today: {income.source}, {formatMoney(income.expectedCents)}
                </li>
              ))}
            </ul>
          )}

          <AddIncomeForm
            // Reset the form whenever the day changes or the set of waiting paychecks does.
            key={`${selected}|${incomes.filter((i) => !i.isExtra && i.actualCents === null).map((i) => i.id).join(",")}`}
            budgetMonthId={budgetMonthId}
            dayIso={selected}
            incomes={incomes}
          />
        </section>
      )}
    </div>
  );
}

function AddIncomeForm({
  budgetMonthId,
  dayIso,
  incomes,
}: {
  budgetMonthId: string;
  dayIso: string;
  incomes: CalendarIncome[];
}) {
  // The planned paychecks still waiting to arrive.
  const waiting = incomes.filter((i) => !i.isExtra && i.actualCents === null);
  // Pre-select the one whose expected date is nearest the tapped day.
  const nearest = [...waiting].sort((a, b) => {
    const gap = (i: CalendarIncome) =>
      i.expectedDate === null ? Number.POSITIVE_INFINITY : Math.abs(dayNumber(i.expectedDate) - dayNumber(dayIso));
    return gap(a) - gap(b);
  })[0];

  const [choice, setChoice] = useState<string>(nearest?.id ?? EXTRA);
  const [amount, setAmount] = useState<string>(nearest ? dollarsInputValue(nearest.expectedCents) : "");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function onChoice(next: string) {
    setChoice(next);
    setError(null);
    const row = waiting.find((i) => i.id === next);
    setAmount(row ? dollarsInputValue(row.expectedCents) : "");
  }

  async function submit(formData: FormData) {
    setBusy(true);
    setError(null);
    try {
      if (choice === EXTRA) {
        const result = await addExtraIncomeAction({}, formData);
        if (result.error) {
          setError(result.error);
          return;
        }
        setName("");
        setAmount("");
      } else {
        await recordIncomeReceivedAction(formData);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form action={submit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="budgetMonthId" value={budgetMonthId} />
      <input type="hidden" name="receivedDate" value={dayIso} />
      {choice !== EXTRA && <input type="hidden" name="incomeId" value={choice} />}

      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
        Add income on this day
        <select value={choice} onChange={(e) => onChoice(e.target.value)} className="input">
          {waiting.map((income) => (
            <option key={income.id} value={income.id}>
              {income.source} — expected {formatMoney(income.expectedCents)}
            </option>
          ))}
          <option value={EXTRA}>Something else (bonus, extra paycheck)</option>
        </select>
      </label>

      {choice === EXTRA && (
        <label className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
          What is it?
          <input
            type="text"
            name="source"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Bonus, extra paycheck…"
            maxLength={80}
            className="input"
          />
        </label>
      )}

      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
        Amount received
        <span className="flex items-center gap-1">
          <span className="font-semibold text-ink">$</span>
          <DollarInput
            name="receivedDollars"
            required
            min="0"
            placeholder="0.00"
            value={amount}
            onValueChange={setAmount}
            className="input w-36"
          />
        </span>
      </label>

      {error && (
        <p className="text-sm font-semibold text-danger" role="alert">
          {error}
        </p>
      )}

      <button type="submit" disabled={busy} className="btn btn-primary btn-sm self-start disabled:opacity-50">
        {busy ? "Saving..." : "Add income"}
      </button>
    </form>
  );
}
