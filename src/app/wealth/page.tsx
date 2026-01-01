// Money tab (docs/DESIGN.md §10.10): how much the household has, where it sits, and
// how it is growing. Read-only; every figure is derived from account balances and
// posted transactions at request time, nothing here is stored as a total.
import { AppNav } from "../AppNav";
import { WealthChart } from "./WealthChart";
import { AccountsChart } from "./AccountsChart";
import { composeAssets } from "@/server/wealth/composition";
import { getWealth } from "@/server/wealth/wealthSeries";
import { formatMoneyCents } from "@/server/budget/moneyFlowSeries";

// Reads live balances, so never prerender at build time.
export const dynamic = "force-dynamic";

function signed(cents: number): string {
  return `${cents < 0 ? "−" : ""}${formatMoneyCents(Math.abs(cents))}`;
}

/** The composition bar's color for this account, so a list row matches its block. */
function swatchFor(slot: number | null | undefined): string {
  return slot ? `var(--viz-${slot})` : "var(--viz-other)";
}

function agoLabel(date: Date | null): string {
  if (!date) return "never synced";
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
  if (minutes < 60) return `updated ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `updated ${hours}h ago`;
  return `updated ${Math.round(hours / 24)}d ago`;
}

export default async function WealthPage() {
  const wealth = await getWealth();
  // Accounts: biggest holdings first; money owed after.
  const holdings = wealth.accounts.filter((a) => !a.liability).sort((a, b) => b.signedCents - a.signedCents);
  const owed = wealth.accounts.filter((a) => a.liability);
  const composition = composeAssets(wealth.accounts);
  // One line per account that ever held money; the stable slot is the account's color everywhere.
  const chartAccounts = holdings
    .filter((a) => wealth.days.some((d) => (d.byAccount[a.id] ?? 0) !== 0))
    .map((a) => ({ id: a.id, name: a.name, slot: composition.slotByAccountId[a.id] ?? null }));

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 bg-surface px-4 pt-6 pb-28">
      <AppNav active="money" />
      <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">Money</h1>

      <section className="card flex flex-col gap-4 p-5" aria-labelledby="net-heading">
        <div className="flex flex-col gap-0.5">
          <h2 id="net-heading" className="text-xs font-semibold text-ink-soft">
            Net Worth
          </h2>
          <p className="font-display text-4xl font-extrabold text-ink">{signed(wealth.netCents)}</p>
        </div>
        <dl className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs font-semibold text-ink-soft">Assets</dt>
            <dd className="font-display text-xl font-extrabold text-ink">{formatMoneyCents(wealth.holdingCents)}</dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs font-semibold text-ink-soft">Liabilities</dt>
            <dd className="font-display text-xl font-extrabold text-ink">{formatMoneyCents(Math.abs(wealth.owedCents))}</dd>
          </div>
        </dl>
      </section>

      <section className="card flex flex-col gap-4 p-5" aria-labelledby="growth-heading">
        <div className="flex flex-col gap-0.5">
          <h2 id="growth-heading" className="font-display text-lg font-extrabold text-ink">
            Net Worth History
          </h2>
        </div>
        <WealthChart
          days={wealth.days}
          accounts={wealth.accounts.map((a) => ({ id: a.id, name: a.name }))}
        />
      </section>

      <section className="card flex flex-col gap-4 p-5" aria-labelledby="by-account-heading">
        <h2 id="by-account-heading" className="font-display text-lg font-extrabold text-ink">
          Balance by Account
        </h2>
        <AccountsChart days={wealth.days} accounts={chartAccounts} />
      </section>

      <section className="card viz-money flex flex-col gap-4 p-5" aria-labelledby="where-heading">
        <h2 id="where-heading" className="font-display text-lg font-extrabold text-ink">
          Accounts
        </h2>
        {wealth.accounts.length === 0 ? (
          <p className="text-sm text-ink-soft">No accounts.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {holdings.map((a) => (
              <li key={a.id} className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2 text-sm font-bold text-ink">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-sm"
                      style={{ background: swatchFor(composition.slotByAccountId[a.id]) }}
                    />
                    <span className="truncate">{a.name}</span>
                  </span>
                  <span className="font-display text-base font-extrabold text-ink">{signed(a.signedCents)}</span>
                </div>
                <span className="text-xs text-ink-soft">
                  {a.institution ? `${a.institution} · ` : ""}
                  {agoLabel(a.balanceUpdatedAt)}
                </span>
              </li>
            ))}
            {owed.map((a) => (
              <li key={a.id} className="flex flex-col gap-0.5 border-t border-line pt-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-sm font-bold text-ink">{a.name}</span>
                  <span className="font-display text-base font-extrabold text-ink">{signed(a.signedCents)}</span>
                </div>
                <span className="text-xs text-ink-soft">
                  Liability · {a.institution ? `${a.institution} · ` : ""}
                  {agoLabel(a.balanceUpdatedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
