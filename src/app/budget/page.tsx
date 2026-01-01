// Budget builder (docs/DESIGN.md §10, §13) — where planned amounts and
// income get SET, as distinct from src/app/page.tsx (the Dashboard), which
// is read-only "where things stand right now." Originally one merged page;
// split per an explicit household request that the Dashboard shouldn't be
// where budget values get edited — this matches docs/DESIGN.md §4's
// original architecture sketch, which already had a separate "Budget
// Builder" screen from "Dashboard."
//
// Every number here comes from the exact same already-tested query
// functions the Dashboard uses (getGroupsWithSpending, computeMonthBalance,
// etc.) — this page adds no new business logic, just a different
// presentation (editing forms front-and-center; status/pacing visuals
// intentionally left to the Dashboard) plus the month-lifecycle actions
// (Confirm month, Start next month) that belong with "setting up the plan,"
// not "checking on it."
import { ChartColumn, PiggyBank } from "lucide-react";
import Link from "next/link";
import { categoryClassesFor } from "@/server/budget/categoryColors";
import { computeMonthBalance } from "@/server/budget/confirmMonth";
import { getGroupsWithSpending, getLatestBudgetMonth, nextMonthAlreadyExists } from "@/server/budget/dashboardQueries";
import { listIncomeForMonth, suggestIncomeMatches, summarizeIncome } from "@/server/budget/income";
import { currentDateInChicago, formatDateYYYYMMDD, nextCalendarMonth } from "@/server/import/dateUtils";
import {
  confirmIncomeMatchAction,
  confirmMonthAction,
  createIncomeAction,
  updateIncomeExpectedAction,
  updatePlannedCentsAction,
} from "../actions";
import { AppNav } from "../AppNav";
import { DollarInput } from "../DollarInput";
import { IncomeCalendar, type CalendarIncome } from "../IncomeCalendar";
import { RollForwardForm } from "../RollForwardForm";

// Same reasoning as src/app/page.tsx: this reads live Prisma data directly,
// which Next's static analysis can't see — force per-request rendering so
// it's never baked into the PWA's precache.
export const dynamic = "force-dynamic";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * Format integer cents as USD, rounded to whole dollars — display only. The
 * underlying value is never rounded; this only affects what this page
 * prints as text.
 */
function formatCents(cents: number): string {
  return Math.round(cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}

/** Format integer cents as a plain "12.34" string for a dollar-amount <input> defaultValue. */
function dollarsInputValue(cents: number): string {
  return (cents / 100).toFixed(2);
}

export default async function BudgetPage() {
  const budgetMonth = await getLatestBudgetMonth();

  if (!budgetMonth) {
    return (
      <div className="flex flex-1 flex-col bg-surface pb-24">
        <AppNav active="budget" />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-24 text-center">
          <div className="rounded-full bg-surface-2 p-3">
            <PiggyBank size={24} strokeWidth={2} className="text-ink-soft" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-ink">Budget</h1>
          <p className="max-w-sm text-sm text-ink-soft">
            No budget month found. Run{" "}
            <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[0.9em] text-ink">
              npx prisma db seed
            </code>{" "}
            to create the starter budget.
          </p>
        </div>
      </div>
    );
  }

  const [groups, incomes, suggestions, balance, nextExists] = await Promise.all([
    getGroupsWithSpending(budgetMonth.id),
    listIncomeForMonth(budgetMonth.id),
    suggestIncomeMatches(budgetMonth.id),
    computeMonthBalance(budgetMonth.id),
    nextMonthAlreadyExists(budgetMonth.year, budgetMonth.month),
  ]);
  const incomeSummary = summarizeIncome(incomes);
  const today = currentDateInChicago();

  const isBalanced = balance.balanceCents === 0;
  const nextMonth = nextCalendarMonth(budgetMonth.year, budgetMonth.month);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 bg-surface px-4 pt-6 pb-28 lg:max-w-5xl">
      <AppNav active="budget" />
      <header className="flex items-center justify-between gap-3">
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">
          {MONTH_NAMES[budgetMonth.month - 1]} {budgetMonth.year}
        </h1>
        <div className="flex items-center gap-2">
          <Link href="/trends" className="btn btn-secondary btn-sm inline-flex items-center gap-1.5">
            <ChartColumn size={14} strokeWidth={2.5} />
            Trends
          </Link>
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
              budgetMonth.status === "confirmed" ? "bg-good-soft text-good" : "bg-surface-2 text-ink-soft"
            }`}
          >
            {budgetMonth.status}
          </span>
        </div>
      </header>

      {/* Zero-balance indicator (§10.1) — the number you're working toward while setting planned amounts. */}
      <div
        className={`flex flex-col gap-1 rounded-2xl px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between ${
          isBalanced ? "bg-good-soft text-good" : "bg-caution-soft text-caution"
        }`}
      >
        <span className="font-semibold">
          {isBalanced ? "Every dollar assigned" : balance.balanceCents > 0 ? "Unassigned income" : "Over-assigned"}
        </span>
        <span className="text-xs tabular-nums sm:text-sm">
          {formatCents(balance.incomeCents)} income − {formatCents(balance.plannedCents)} planned ={" "}
          {formatCents(balance.balanceCents)}
        </span>
      </div>

      <section className="flex flex-col gap-3 card p-5">
        <h2 className="font-display text-lg font-extrabold text-ink">Income</h2>
        {incomes.length > 0 && (
          <p className="text-sm tabular-nums text-ink-soft" data-testid="income-summary">
            <span className="font-semibold text-ink">{formatCents(incomeSummary.receivedCents)}</span> received of{" "}
            {formatCents(incomeSummary.expectedCents)} expected · {incomeSummary.receivedCount} of{" "}
            {incomeSummary.totalCount} paycheck{incomeSummary.totalCount === 1 ? "" : "s"}
          </p>
        )}

        {/*
          Deposits the app can see that look like a planned paycheck: one tap to
          confirm (§10.3). Never automatic.
        */}
        {suggestions.length > 0 && (
          <ul className="flex flex-col gap-2">
            {suggestions.map((suggestion) => (
              <li key={suggestion.incomeId}>
                <form
                  action={confirmIncomeMatchAction}
                  className="flex flex-wrap items-center gap-2 rounded-xl bg-accent-soft px-3 py-2 text-xs text-accent"
                >
                  <input type="hidden" name="incomeId" value={suggestion.incomeId} />
                  <input type="hidden" name="transactionId" value={suggestion.transactionId} />
                  <span className="tabular-nums">
                    {suggestion.incomeSource}: looks like it arrived, {formatCents(suggestion.amountCents)} on{" "}
                    {suggestion.postedDate.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}
                    {suggestion.merchant ? ` (${suggestion.merchant})` : ""}
                  </span>
                  <button type="submit" className="btn btn-primary btn-sm">
                    Confirm received
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}

        {/*
          Tap a day to record pay that arrived, including pay the app can't see
          because it landed in an account that isn't connected.
        */}
        <IncomeCalendar
          budgetMonthId={budgetMonth.id}
          year={budgetMonth.year}
          month={budgetMonth.month}
          todayIso={`${today.year}-${String(today.month).padStart(2, "0")}-${String(today.day).padStart(2, "0")}`}
          incomes={incomes.map(
            (income): CalendarIncome => ({
              id: income.id,
              source: income.source,
              expectedCents: income.expectedCents,
              expectedDate: income.expectedDate ? income.expectedDate.toISOString().slice(0, 10) : null,
              actualCents: income.actualCents,
              receivedDate: income.receivedDate ? income.receivedDate.toISOString().slice(0, 10) : null,
              isExtra: income.isExtra,
            }),
          )}
        />

        {incomes.length === 0 && (
          <p className="text-sm text-ink-soft">No income sources. Add one below.</p>
        )}
        <ul className="flex flex-col divide-y divide-line">
          {incomes.map((income) => (
            <li key={income.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
              <span className="font-medium text-ink">{income.source}</span>
              <form
                action={updateIncomeExpectedAction}
                noValidate
                className="flex flex-wrap items-center gap-1.5 text-xs"
              >
                <input type="hidden" name="incomeId" value={income.id} />
                <label className="flex items-center gap-1 text-ink-soft">
                  $
                  <DollarInput
                    min="0"
                    name="expectedDollars"
                    defaultValue={dollarsInputValue(income.expectedCents)}
                    className="min-h-11 w-24 input"
                  />
                </label>
                <input
                  type="date"
                  name="expectedDate"
                  defaultValue={income.expectedDate ? formatDateYYYYMMDD(income.expectedDate) : ""}
                  className="input"
                />
                <button
                  type="submit"
                  className="inline-flex min-h-11 items-center justify-center btn btn-secondary"
                >
                  Save
                </button>
              </form>
            </li>
          ))}
        </ul>

        <form
          action={createIncomeAction}
          noValidate
          className="flex flex-wrap items-end gap-1.5 border-t border-line pt-3 text-xs"
        >
          <input type="hidden" name="budgetMonthId" value={budgetMonth.id} />
          <label className="flex flex-col gap-1 text-ink-soft">
            Source
            <input
              type="text"
              name="source"
              placeholder="Paycheck A"
              required
              className="min-h-11 w-32 input placeholder:text-ink-soft"
            />
          </label>
          <label className="flex flex-col gap-1 text-ink-soft">
            Expected $
            <DollarInput
              min="0"
              name="expectedDollars"
              required
              className="min-h-11 w-24 input"
            />
          </label>
          <label className="flex flex-col gap-1 text-ink-soft">
            Expected date
            <input
              type="date"
              name="expectedDate"
              className="input"
            />
          </label>
          <button
            type="submit"
            className="btn btn-primary"
          >
            Add income source
          </button>
        </form>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {groups.map((group) => {
          // Same derived identity color the dashboard uses, so a group looks
          // like itself on both screens (categoryColors.ts is pure/stable).
          const category = categoryClassesFor(group.name);
          return (
          <section key={group.id} className="card flex flex-col overflow-hidden">
            <div className={`flex items-center gap-2.5 px-5 py-3 ${category.band}`}>
              <span className={`h-3 w-3 shrink-0 rounded-full ${category.dot}`} />
              <h2 className={`font-display text-lg font-extrabold ${category.text}`}>{group.name}</h2>
            </div>
            <div className="flex flex-col gap-3 p-5 pt-4">
            {group.lines.length === 0 ? (
              <p className="pl-1 text-sm text-ink-soft">No lines yet.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {group.lines.map((line) => (
                  <li key={line.id} className="flex flex-col gap-1.5 py-3 first:pt-0">
                    <div className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-2 text-ink">
                        {line.name}
                        {line.isSinkingFund && (
                          <span className="inline-flex items-center rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent">
                            Sinking fund
                          </span>
                        )}
                      </span>
                      {/* Sinking-fund saved balance dropped here for the same
                          reason as on the dashboard — it lives on the Funds
                          tab, where it has a progress bar and a target. */}
                      <span className="text-xs tabular-nums text-ink-soft">
                        Spent {formatCents(line.spentCents)}
                      </span>
                    </div>
                    <form action={updatePlannedCentsAction} noValidate className="flex items-center gap-1.5">
                      <input type="hidden" name="budgetLineId" value={line.id} />
                      <span className="text-sm text-ink-soft">Planned $</span>
                      <DollarInput
                        min="0"
                        name="plannedDollars"
                        defaultValue={dollarsInputValue(line.plannedCents)}
                        className="min-h-11 w-24 input"
                      />
                      <button
                        type="submit"
                        className="inline-flex min-h-11 items-center justify-center btn btn-secondary"
                      >
                        Save
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
            </div>
          </section>
          );
        })}
      </div>

      <footer className="flex flex-col gap-4 card p-5">
        {budgetMonth.status === "draft" ? (
          <form action={confirmMonthAction} className="flex flex-col items-start gap-2">
            <input type="hidden" name="budgetMonthId" value={budgetMonth.id} />
            {!isBalanced && (
              <p className="text-sm tabular-nums text-caution" role="alert">
                Not balanced yet ({formatCents(balance.balanceCents)}{" "}
                {balance.balanceCents > 0 ? "unassigned" : "over-assigned"}) (confirmation still allowed).
              </p>
            )}
            <button
              type="submit"
              className="btn btn-primary"
            >
              Confirm month
            </button>
          </form>
        ) : (
          !isBalanced && (
            <p className="text-sm tabular-nums text-caution" role="alert">
              Confirmed while unbalanced ({formatCents(balance.balanceCents)}{" "}
              {balance.balanceCents > 0 ? "unassigned" : "over-assigned"}).
            </p>
          )
        )}

        {!nextExists && (
          <RollForwardForm
            sourceBudgetMonthId={budgetMonth.id}
            label={`Start ${MONTH_NAMES[nextMonth.month - 1]} ${nextMonth.year}`}
          />
        )}
      </footer>
    </div>
  );
}
