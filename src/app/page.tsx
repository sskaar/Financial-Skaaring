// Budget dashboard (docs/DESIGN.md §10, Phase 5; polished in Phase 6, §13;
// split from budget-editing in a later Phase 6 pass per an explicit
// household request — see src/app/budget/page.tsx). READ-ONLY "where things
// stand right now": every group/line with live planned/spent/remaining (via
// computeLineSpending, §10.2), a sinking-fund badge, a pacing-aware
// good/caution/over status per line (lineStatus.ts) driving that line's
// remaining-amount color and progress-bar fill, 
// a "Money in & out" chart (running totals through the month, §10.8), a hero
// "left to spend" tile, a compact overspend-alert banner, a "Day X of N"
// month-progress indicator (only when the displayed month is the real
// current calendar month), and a responsive 2-column group layout on wider
// viewports. No editing forms live on this page at all — setting planned
// amounts, editing expected income, recording paychecks (the income calendar),
// confirming the month, and rolling forward to the next month are all on
// src/app/budget/page.tsx. Income is deliberately NOT on this page.
import { APP_TIMEZONE } from "@/server/timezone";
import { AlertTriangle, ClipboardList, Gauge, Wallet } from "lucide-react";
import { getGroupsWithSpending, getLatestBudgetMonth, type LineWithSpending } from "@/server/budget/dashboardQueries";
import { categoryClassesFor } from "@/server/budget/categoryColors";
import { getLineStatus, type LineStatus } from "@/server/budget/lineStatus";
import { getMoneyFlow } from "@/server/budget/moneyFlow";
import { getSyncStatus } from "@/server/plaid/syncStatus";
import { currentDateInChicago, lastDayOfMonth, nextCalendarMonth } from "@/server/import/dateUtils";
import { MoneyFlowCard } from "./MoneyFlowCard";
import { RollForwardForm } from "./RollForwardForm";
import { AppNav } from "./AppNav";
import { ChargeAlertBanner } from "./ChargeAlertBanner";
import { UpcomingRenewals } from "./UpcomingRenewals";
import { ReviewPrompt } from "./ReviewPrompt";
import { RefreshButton } from "./RefreshButton";
import { DemoToggle } from "./DemoToggle";

// This page reads live data straight from Prisma (not `fetch`), which Next's
// static analysis can't see — without this, `next build` could silently
// prerender it once against build-time data and bake that into the PWA's
// static shell. Force dynamic (per-request) rendering so it's never baked
// into the service worker's precache.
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
 * underlying value is never rounded (computeLineSpending etc. stay exact to
 * the cent); this only affects what this page prints as text.
 */
function formatCents(cents: number): string {
  return Math.round(cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}

/**
 * Exact cents, for the Remaining Budget breakdown.
 *
 * `formatCents` above deliberately rounds to whole dollars for the big
 * glanceable figures. That rounding cannot be used for a breakdown that has
 * to ADD UP: rounding each component independently lets the displayed
 * subtotals disagree with the displayed total by a dollar (planned $100.50
 * and spent $0.40 would render as 101 − 0 = 100). The breakdown exists to
 * reconcile the headline, so it shows exact values.
 */
function formatCentsExact(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/**
 * Width (0-100) for a budget line's slim spentCents/plannedCents progress
 * bar (Phase 6 polish, docs/DESIGN.md §13). Deliberately mirrors the ratio
 * named in the task brief (spent/planned, NOT plannedCents +
 * sinkingBalanceCents) — a sinking-fund line can visually read as "full" here
 * while its already-computed `remainingCents` (which does include the
 * sinking balance) still keeps it out of the caution/over treatment.
 * plannedCents is always >= 0 (CLAUDE.md rule 4), so the only divide-by-zero
 * case is plannedCents === 0, handled explicitly below.
 */
function lineProgressPercent(spentCents: number, plannedCents: number): number {
  if (plannedCents <= 0) {
    return spentCents > 0 ? 100 : 0;
  }
  // spentCents is net of refunds and can be negative; a bar can't be.
  return Math.max(0, Math.min(100, Math.round((spentCents / plannedCents) * 100)));
}

const STATUS_BAR_FILL: Record<LineStatus, string> = {
  good: "bg-good",
  caution: "bg-caution",
  over: "bg-over",
};

const STATUS_TEXT: Record<LineStatus, string> = {
  good: "text-good",
  caution: "text-caution",
  over: "text-over",
};

// Accessibility (§13 Phase 6): "caution" vs "good" must not be conveyed by
// hue alone (WCAG 1.4.1) — good/over already carry a shape difference (over
// also gets bold text + a row tint), so caution additionally gets a small
// pace-gauge icon. null for "good", which intentionally stays icon-free as
// the quiet/default state.
const STATUS_ICON: Record<LineStatus, typeof AlertTriangle | null> = {
  good: null,
  caution: Gauge,
  over: AlertTriangle,
};

interface LineDisplay {
  /** null for sinking-fund lines that aren't overspent — they get an accent-based treatment instead of a pacing status. */
  status: LineStatus | null;
  barColor: string;
  textColor: string;
  rowBg: string;
}

/**
 * Derives this line's pacing-aware visual treatment (§13 Phase 6). Sinking-
 * fund lines opt out of the good/caution pacing scale — saving toward one is
 * inherently a positive "money set aside" moment, not a spending-pace
 * question, so on-track sinking funds get the brand accent instead. But a
 * sinking fund can still be genuinely overspent beyond its plan PLUS its
 * entire saved cushion (remainingCents, §10.2, already nets the sinking
 * balance in) — that still needs the "over" treatment so it isn't silently
 * excluded from the overspend banner below.
 */
function lineDisplay(line: LineWithSpending, dayOfMonth: number, daysInMonth: number): LineDisplay {
  if (line.isSinkingFund) {
    if (line.remainingCents < 0) {
      return { status: "over", barColor: STATUS_BAR_FILL.over, textColor: STATUS_TEXT.over, rowBg: "bg-over-soft" };
    }
    return { status: null, barColor: "bg-accent", textColor: "text-accent", rowBg: "" };
  }
  const status = getLineStatus({
    spentCents: line.spentCents,
    plannedCents: line.plannedCents,
    dayOfMonth,
    daysInMonth,
  });
  return {
    status,
    barColor: STATUS_BAR_FILL[status],
    textColor: STATUS_TEXT[status],
    rowBg: status === "over" ? "bg-over-soft" : "",
  };
}

export default async function Home() {
  // Exactly one BudgetMonth exists until the first roll-forward (Phase 1),
  // but order by recency to be explicit about which one is "current" now
  // that more than one can exist.
  const budgetMonth = await getLatestBudgetMonth();

  if (!budgetMonth) {
    return (
      <div className="flex flex-1 flex-col bg-surface pb-24">
        <AppNav active="dashboard" />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-24 text-center">
          <div className="rounded-full bg-surface-2 p-3">
            <ClipboardList size={24} strokeWidth={2} className="text-ink-soft" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-ink">Household Budgeting</h1>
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

  const [groups, moneyFlow, syncStatus] = await Promise.all([
    getGroupsWithSpending(budgetMonth.id),
    getMoneyFlow(budgetMonth.id),
    getSyncStatus(),
  ]);

  // Month progress (§13 Phase 6): only meaningful when the displayed
  // BudgetMonth actually IS the real current calendar month — a past/future
  // month has no "today" to be partway through.
  const today = currentDateInChicago();
  const isCurrentCalendarMonth = budgetMonth.year === today.year && budgetMonth.month === today.month;
  const daysInDisplayedMonth = lastDayOfMonth(budgetMonth.year, budgetMonth.month);
  const percentThroughMonth = Math.round((today.day / daysInDisplayedMonth) * 100);

  // Pacing-aware line status (§13 Phase 6) compares against TODAY's
  // real-world pace only when the displayed month IS the real current
  // calendar month (matching isCurrentCalendarMonth's gate on the "Day X of
  // N" indicator above). For a stale/past BudgetMonth still on-screen because
  // the household hasn't rolled forward yet, "today" isn't a day inside that
  // month at all — treating it as fully elapsed (dayOfMonth ==
  // daysInDisplayedMonth, i.e. 100% pace) is the only sane pacing baseline
  // for a finished month, so a line lands on "good" or "over" by its final
  // totals rather than a false "caution" derived from today's day-of-month
  // in a month that isn't this one.
  const effectiveDayOfMonth = isCurrentCalendarMonth ? today.day : daysInDisplayedMonth;

  // Hero tile total (§13 Phase 6): a plain reduce over the already-fetched
  // groups data, no new query needed.
  //
  // The three components are summed alongside the total so the info popover
  // can show the arithmetic that actually produces the headline number.
  const heroTotals = groups.reduce(
    (totals, group) =>
      group.lines.reduce(
        (acc, line) => ({
          plannedCents: acc.plannedCents + line.plannedCents,
          // Only a sinking fund's saved balance counts toward what's spendable
          // — mirroring computeLineSpending's own remainingCents formula.
          savedCents: acc.savedCents + (line.isSinkingFund ? line.sinkingBalanceCents : 0),
          spentCents: acc.spentCents + line.spentCents,
          remainingCents: acc.remainingCents + line.remainingCents,
        }),
        totals,
      ),
    { plannedCents: 0, savedCents: 0, spentCents: 0, remainingCents: 0 },
  );
  const totalLeftToSpendCents = heroTotals.remainingCents;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-5 bg-surface px-4 pt-6 pb-28 lg:max-w-5xl">
      <AppNav active="dashboard" />
      <ChargeAlertBanner />
      <ReviewPrompt />
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">
            {MONTH_NAMES[budgetMonth.month - 1]} {budgetMonth.year}
          </h1>
          {/*
            Replaced the BudgetMonth status pill ("confirmed"/"draft") that
            used to sit here. That state is set on the Budget page and is still
            shown there; what the household wants when opening the dashboard is
            whether the numbers are current.
          */}
          <div className="flex items-center gap-3">
          <DemoToggle />
          <RefreshButton
            lastSyncedIso={syncStatus.lastSyncedAt?.toISOString() ?? null}
            lastSyncedAbsolute={
              syncStatus.lastSyncedAt
                ? syncStatus.lastSyncedAt.toLocaleString("en-US", {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    // Every other date window in this app is America/Chicago
                    // (CLAUDE.md rule 8); pinning it here keeps the label from
                    // depending on the server's own timezone.
                    timeZone: APP_TIMEZONE,
                  })
                : null
            }
            hasConnection={syncStatus.itemCount > 0}
          />
          </div>
        </div>

        {/* Month progress (§13 Phase 6) — only shown when this IS the real current calendar month. */}
        {isCurrentCalendarMonth && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs text-ink-soft">
              <span>
                Day {today.day} of {daysInDisplayedMonth}
              </span>
              <span>{percentThroughMonth}% through the month</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
              <div
                className="h-full rounded-full bg-ink-soft"
                style={{ width: `${Math.min(100, percentThroughMonth)}%` }}
              />
            </div>
          </div>
        )}
      </header>

      {/*
        Hero tile (§13 Phase 6): the one number the household opens this page
        to see.

        The standalone overspend banner that used to sit below this was
        removed — every overspent line already shows itself in its own group
        card below (bold "over" text, a tinted row, a warning icon), so the
        banner was a second copy of information that was never more than a
        scroll away.

        The §10.1 zero-balance readout (income − planned) lives on the Budget
        page, where the plan is set: income isn't shown on this dashboard.
      */}
      {/*
        When the calendar has moved past the latest budget month (it's November
        and the newest budget is October), everything on this page is still the
        OLD month, so this month's spending and paychecks have nowhere to land.
        Say so, with the button that starts the next one (the same roll-forward
        the Budget page offers, §10.1).
      */}
      {!isCurrentCalendarMonth && budgetMonth.year * 12 + budgetMonth.month < today.year * 12 + today.month && (
        <section className="card flex flex-col gap-3 border-2 border-accent p-5" role="status">
          <h2 className="font-display text-lg font-extrabold text-ink">
            {MONTH_NAMES[today.month - 1]} Budget Not Started
          </h2>
          <RollForwardForm
            sourceBudgetMonthId={budgetMonth.id}
            label={`Start ${MONTH_NAMES[nextCalendarMonth(budgetMonth.year, budgetMonth.month).month - 1]}`}
          />
        </section>
      )}

      {/* Remaining Budget with the arithmetic behind it (planned + saved in funds - spent). */}
      <section
        className="card-accent grid items-center gap-5 px-5 py-5 md:grid-cols-[auto_1fr] md:gap-10 md:px-8"
        aria-label="Remaining Budget"
      >
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-2 text-sm font-semibold opacity-90">
            <Wallet size={16} strokeWidth={2} />
            Remaining Budget
          </span>
          <span className="font-display text-5xl font-black tracking-tight tabular-nums">
            {formatCents(totalLeftToSpendCents)}
          </span>
        </div>
        <dl className="grid grid-cols-3 gap-3 border-t border-white/25 pt-4 text-sm md:border-t-0 md:border-l md:pt-0 md:pl-10">
          <div className="flex min-w-0 flex-col gap-0.5">
            <dt className="opacity-80">Planned</dt>
            <dd className="truncate text-base font-semibold tabular-nums">{formatCentsExact(heroTotals.plannedCents)}</dd>
          </div>
          <div className="flex min-w-0 flex-col gap-0.5">
            <dt className="opacity-80">Saved</dt>
            <dd className="truncate text-base font-semibold tabular-nums">{formatCentsExact(heroTotals.savedCents)}</dd>
          </div>
          <div className="flex min-w-0 flex-col gap-0.5">
            <dt className="opacity-80">Spent</dt>
            <dd className="truncate text-base font-semibold tabular-nums">{formatCentsExact(heroTotals.spentCents)}</dd>
          </div>
        </dl>
      </section>

      <UpcomingRenewals />

      <MoneyFlowCard
        flow={moneyFlow}
        throughDay={isCurrentCalendarMonth ? today.day : daysInDisplayedMonth}
        monthName={MONTH_NAMES[budgetMonth.month - 1]}
      />

      <div className="columns-1 gap-4 md:columns-2">
        {groups.map((group) => {
          // Identity color, not status color — see categoryColors.ts. The
          // per-line good/caution/over treatment below is untouched by this.
          const category = categoryClassesFor(group.name);
          return (
          <section key={group.id} className="card mb-4 flex break-inside-avoid flex-col overflow-hidden">
            <div className={`flex items-center gap-2.5 px-4 py-2 ${category.band}`}>
              <span className={`h-3 w-3 shrink-0 rounded-full ${category.dot}`} />
              <h2 className={`font-display text-lg font-extrabold ${category.text}`}>{group.name}</h2>
            </div>
            <div className="flex flex-col gap-2 px-4 pb-3 pt-2">
            {group.lines.length === 0 ? (
              <p className="pl-1 text-sm text-ink-soft">No lines yet.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {group.lines.map((line) => {
                  const display = lineDisplay(line, effectiveDayOfMonth, daysInDisplayedMonth);
                  const percent = lineProgressPercent(line.spentCents, line.plannedCents);
                  // Accessibility: caution must read as distinct from good by
                  // more than hue alone (over already gets bold text + a row
                  // tint on top of its icon).
                  const StatusIcon = display.status ? STATUS_ICON[display.status] : null;
                  return (
                    <li
                      key={line.id}
                      className={`flex flex-col gap-1.5 rounded-xl px-3 py-2 first:pt-0 ${display.rowBg}`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="flex items-center gap-2 text-ink">
                          {line.name}
                          {line.isSinkingFund && (
                            <span className="inline-flex items-center rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent">
                              Sinking fund
                            </span>
                          )}
                        </span>
                        <span
                          className={`flex items-center gap-1 text-sm tabular-nums ${
                            display.status === "over" ? "font-semibold " + display.textColor : display.textColor
                          }`}
                        >
                          {StatusIcon && <StatusIcon size={14} strokeWidth={2.5} />}
                          {formatCents(line.remainingCents)} left
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span
                          className={`tabular-nums ${
                            display.status === "over" ? "font-medium " + display.textColor : "text-ink-soft"
                          }`}
                        >
                          {/*
                            Just the figures. The "— overspent" suffix and the
                            sinking-fund "(+$X saved)" aside were both dropped
                            as redundant: an overspent line already reads as
                            such from its color, bold weight, row tint and
                            warning icon, and a fund's saved balance is shown
                            properly on the Funds tab. A fund's balance is
                            still counted in the "left" figure above — it just
                            isn't spelled out here.
                          */}
                          Spent {formatCents(line.spentCents)} of {formatCents(line.plannedCents)}
                        </span>
                      </div>
                      <div className="track">
                        <div
                          className={`h-full rounded-full ${display.barColor}`}
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            </div>
          </section>
          );
        })}
      </div>
    </div>
  );
}
