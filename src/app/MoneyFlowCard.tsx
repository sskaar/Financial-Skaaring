/**
 * The dashboard's "Money in & out" card (docs/DESIGN.md §10.8): three headline
 * figures, then the running-totals chart. Server-rendered; only the chart itself
 * (hover, keyboard, resizing) is a Client Component.
 */
import { MoneyFlowChart } from "./MoneyFlowChart";
import { cumulativeFlow, formatMoneyCents } from "@/server/budget/moneyFlowSeries";
import type { MoneyFlow } from "@/server/budget/moneyFlow";

export function MoneyFlowCard({
  flow,
  throughDay,
  monthName,
}: {
  flow: MoneyFlow;
  throughDay: number;
  monthName: string;
}) {
  // The figures are the chart's own end values, so the two can never disagree.
  const points = cumulativeFlow(flow.days, throughDay);
  const totals = points[points.length - 1] ?? { day: 1, inCents: 0, outCents: 0 };
  const netCents = totals.inCents - totals.outCents;

  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="money-flow-heading">
      <div className="flex flex-col gap-0.5">
        <h2 id="money-flow-heading" className="font-display text-lg font-extrabold text-ink">
          Cash Flow
        </h2>
      </div>

      {/* Proportional figures on the big numbers; tabular only where numbers line up in columns. */}
      <dl className="grid grid-cols-3 gap-3">
        <Figure label="In" value={formatMoneyCents(totals.inCents)} />
        <Figure label="Out" value={formatMoneyCents(totals.outCents)} />
        <Figure
          label="Net"
          value={`${netCents < 0 ? "−" : "+"}${formatMoneyCents(Math.abs(netCents))}`}
          tone={netCents < 0 ? "behind" : "ahead"}
          caption={netCents < 0 ? "more out than in" : "ahead"}
        />
      </dl>

      <MoneyFlowChart
        year={flow.year}
        throughDay={throughDay}
        days={flow.days}
        monthName={monthName}
      />
    </section>
  );
}

function Figure({
  label,
  value,
  tone,
  caption,
}: {
  label: string;
  value: string;
  tone?: "ahead" | "behind";
  caption?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs font-semibold text-ink-soft">{label}</dt>
      <dd
        className={`truncate font-display text-xl font-extrabold ${
          tone === "behind" ? "text-danger" : tone === "ahead" ? "text-good-dark" : "text-ink"
        }`}
      >
        {value}
      </dd>
      {/* The sign and this word carry the meaning, so colour is never the only cue. */}
      {caption && <dd className="text-xs text-ink-soft">{caption}</dd>}
    </div>
  );
}
