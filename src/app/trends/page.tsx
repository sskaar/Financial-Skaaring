// Trends (docs/DESIGN.md §10.14): how planned and actual spending have moved across the budget
// months. Every number is derived from the §10.2 spend of each month; nothing is stored.
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { AppNav } from "../AppNav";
import { formatMoneyCents } from "@/server/budget/moneyFlowSeries";
import { findMovers, groupOptions, monthSeries, monthShortName, type Mover } from "@/server/budget/trends";
import { loadTrendData } from "@/server/budget/trendsData";
import { CategoryPicker } from "./CategoryPicker";
import { TrendsChart } from "./TrendsChart";

// Reads live data, so never prerender at build time.
export const dynamic = "force-dynamic";

const WINDOWS = [6, 12] as const;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function MoverList({ title, movers, direction }: { title: string; movers: Mover[]; direction: "up" | "down" }) {
  const Icon = direction === "up" ? ArrowUpRight : ArrowDownRight;
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="text-xs font-bold uppercase tracking-wide text-ink-soft">{title}</h3>
      {movers.length === 0 ? (
        <p className="text-sm text-ink-soft">None</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {movers.map((m) => (
            <li key={`${m.group}|${m.line}`} className="flex items-center justify-between gap-3 py-2">
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-bold text-ink">{m.line}</span>
                <span className="text-xs text-ink-soft">
                  {formatMoneyCents(m.latestCents)} vs {formatMoneyCents(m.averageCents)} average
                </span>
              </span>
              <span
                className={`inline-flex shrink-0 items-center gap-1 text-sm font-bold tabular-nums ${
                  direction === "up" ? "text-caution" : "text-good-dark"
                }`}
              >
                <Icon size={14} strokeWidth={2.5} aria-hidden />
                {formatMoneyCents(Math.abs(m.changeCents))}
                {m.changePercent !== null && (
                  <span className="text-xs font-semibold text-ink-soft">
                    ({m.changePercent > 0 ? "+" : "−"}
                    {Math.abs(m.changePercent)}%)
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default async function TrendsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const requested = Number(first(params.months));
  const months = (WINDOWS as readonly number[]).includes(requested) ? requested : 6;

  const { current, months: data } = await loadTrendData(months);
  const options = groupOptions(data);

  // A group or "Group|Line"; anything unknown falls back to the biggest group.
  const requestedCategory = first(params.category);
  const [requestedGroup, requestedLine] = requestedCategory.split("|");
  const group = options.find((g) => g.name === requestedGroup) ?? options[0] ?? null;
  const line = group && requestedLine && group.lines.includes(requestedLine) ? requestedLine : null;
  const categoryValue = group ? (line ? `${group.name}|${line}` : group.name) : "";

  const overall = monthSeries(data, current, months);
  const category = group ? monthSeries(data, current, months, { group: group.name, line }) : [];
  const movers = findMovers(data, current);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 bg-surface px-4 pt-6 pb-28 lg:max-w-3xl">
      <AppNav active="budget" />
      <header className="flex items-center justify-between gap-3">
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">Trends</h1>
        <div className="flex gap-2" role="group" aria-label="Time range">
          {WINDOWS.map((w) => (
            <Link
              key={w}
              href={`/trends?months=${w}${categoryValue ? `&category=${encodeURIComponent(categoryValue)}` : ""}`}
              aria-current={w === months ? "true" : undefined}
              className={`rounded-full border-2 px-3 py-1 text-sm font-semibold ${
                w === months ? "border-accent bg-accent-soft text-accent" : "border-line bg-card text-ink-soft"
              }`}
            >
              {w} months
            </Link>
          ))}
        </div>
      </header>

      <section className="card flex flex-col gap-3 p-5" aria-label="Planned vs spent">
        <h2 className="font-display text-lg font-extrabold text-ink">Planned vs Spent</h2>
        <TrendsChart title={`Planned vs spent, last ${months} months`} series={overall} />
      </section>

      {group && (
        <section className="card flex flex-col gap-3 p-5" aria-label="Category over time">
          <h2 className="font-display text-lg font-extrabold text-ink">Category Over Time</h2>
          <CategoryPicker groups={options} value={categoryValue} months={months} />
          <TrendsChart
            title={`${line ? `${group.name}, ${line}` : group.name}, last ${months} months`}
            series={category}
          />
        </section>
      )}

      {movers.month && (
        <section className="card flex flex-col gap-4 p-5" aria-label="Biggest movers">
          <h2 className="font-display text-lg font-extrabold text-ink">
            Movers in {monthShortName(movers.month.month)} {movers.month.year}
          </h2>
          <MoverList title="Spending more" movers={movers.up} direction="up" />
          <MoverList title="Spending less" movers={movers.down} direction="down" />
        </section>
      )}
    </div>
  );
}
