// Funds tab (docs/DESIGN.md §10.x) — icon-based mid-term savings goals, built
// on the existing BudgetLine.isSinkingFund/sinkingBalanceCents mechanism
// (Christmas/Vacation already used it, just with no way to actually
// accumulate — see rollForwardMonth.ts) rather than a parallel data model.
// Plaid account management lives in Settings.
import { PiggyBank, Target } from "lucide-react";
import { getLatestBudgetMonth } from "@/server/budget/dashboardQueries";
import { getSavingsPool, listFunds } from "@/server/budget/funds";
import { AppNav } from "../AppNav";
import { AllocateFromPoolForm } from "./AllocateFromPoolForm";
import { EditFundForm } from "./EditFundForm";
import { FundIcon } from "./FundIcon";
import { FundProgress } from "./FundProgress";
import { NewFundForm } from "./NewFundForm";
import { categoryClassesFor } from "@/server/budget/categoryColors";
import type { FundIconKey } from "@/server/budget/fundIcons";

// Same rationale as src/app/page.tsx: reads live Prisma data every request,
// which Next's static analysis can't see — force dynamic rendering so this
// is never baked into the PWA's precached static shell.
export const dynamic = "force-dynamic";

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

function fundPercent(balanceCents: number, targetCents: number | null): number {
  if (targetCents === null || targetCents <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((balanceCents / targetCents) * 100)));
}

export default async function FundsPage() {
  const budgetMonth = await getLatestBudgetMonth();

  if (!budgetMonth) {
    return (
      <div className="flex flex-1 flex-col bg-surface pb-24">
        <AppNav active="funds" />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-24 text-center">
          <div className="rounded-full bg-surface-2 p-3">
            <Target size={24} strokeWidth={2} className="text-ink-soft" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-ink">Funds</h1>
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

  const [funds, pool] = await Promise.all([listFunds(budgetMonth.id), getSavingsPool(budgetMonth.id)]);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 bg-surface px-4 pt-6 pb-28 lg:max-w-5xl">
      <AppNav active="funds" />
      <header className="flex flex-col gap-1">
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">Funds</h1>
      </header>

      {pool && (
        <section className="flex flex-col gap-3 card p-5">
          <h2 className="flex items-center gap-2 font-display text-lg font-extrabold text-ink">
            <PiggyBank size={20} strokeWidth={2} className="text-ink-soft" />
            Savings Pool
          </h2>
          <p className="font-display text-2xl font-black tabular-nums text-ink">
            {formatCents(pool.sinkingBalanceCents)}
          </p>
          {funds.length > 0 && pool.sinkingBalanceCents > 0 && (
            <AllocateFromPoolForm
              poolLineId={pool.id}
              funds={funds.map((f) => ({ id: f.id, name: f.name }))}
            />
          )}
        </section>
      )}

      {funds.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 card py-14 text-center">
          <div className="rounded-full bg-surface-2 p-3">
            <Target size={22} strokeWidth={2} className="text-ink-soft" />
          </div>
          <p className="font-semibold text-ink">No funds yet</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {funds.map((fund) => {
            const percent = fundPercent(fund.sinkingBalanceCents, fund.targetCents);
            return (
              <section
                key={fund.id}
                className="card relative flex flex-col overflow-hidden"
              >
                {/* Identity band, same derivation the budget groups use, so
                    each fund is distinguishable at a glance in the grid. */}
                <div
                  className={`flex items-center gap-3 px-5 py-4 pr-12 ${categoryClassesFor(fund.name).band}`}
                >
                  <FundIcon
                    icon={(fund.icon as FundIconKey) ?? "piggyBank"}
                    imageSrc={fund.imagePath ? `/api/funds/${fund.id}/image` : null}
                    name={fund.name}
                  />
                  <div className="flex flex-col">
                    <span
                      className={`font-display text-base font-extrabold ${categoryClassesFor(fund.name).text}`}
                    >
                      {fund.name}
                    </span>
                    <span className="text-xs tabular-nums text-ink-soft">
                      {formatCents(fund.sinkingBalanceCents)}
                      {fund.targetCents !== null ? ` of ${formatCents(fund.targetCents)}` : " saved"}
                    </span>
                  </div>
                </div>
                <div className="flex flex-col gap-3 p-5 pt-4">

                {/* No target means there is nothing to be a percentage of. */}
                {fund.targetCents !== null && (
                  <FundProgress
                    percent={percent}
                    atGoal={fund.sinkingBalanceCents >= fund.targetCents}
                  />
                )}

                {/* Read-only — the monthly contribution is only ever editable from the Edit modal (EditFundForm), not adjustable in passing here. */}
                <span className="text-xs text-ink-soft">
                  Contributing {formatCents(fund.plannedCents)}/mo
                </span>

                </div>

                <EditFundForm
                  budgetLineId={fund.id}
                  name={fund.name}
                  icon={(fund.icon as FundIconKey) ?? null}
                  hasImage={fund.imagePath !== null}
                  targetCents={fund.targetCents}
                  plannedCents={fund.plannedCents}
                />
              </section>
            );
          })}
        </div>
      )}

      <NewFundForm budgetMonthId={budgetMonth.id} />
    </div>
  );
}
