"use client";

/**
 * Planned vs Spent by month (docs/DESIGN.md §10.14): one pair of columns per month on ONE
 * axis, planned in blue and spent in orange (the same validated pair as the Money in & out
 * chart, see globals.css). Built to the app's data-viz guidance: thin rounded columns
 * anchored to the baseline with a 2px gap between the pair, a legend for the two series,
 * recessive gridlines, text in text tokens, a tooltip for touch, pointer and keyboard, and a
 * table with the same numbers.
 *
 * The SVG is drawn at the container's real pixel width so text stays readable on a phone.
 */
import { useEffect, useRef, useState } from "react";
import { formatAxisTick, formatMoneyCents, niceAxis } from "@/server/budget/moneyFlowSeries";
import { monthShortName, type MonthPoint } from "@/server/budget/trends";

const HEIGHT = 240;
const MARGIN = { top: 14, right: 12, bottom: 30, left: 54 };
const MIN_WIDTH = 280;
const MAX_PAIR_WIDTH = 40;
const PAIR_GAP = 2;
const PLANNED_COLOR = "var(--viz-in)";
const SPENT_COLOR = "var(--viz-out)";

/** A column with 4px rounded data-end, flat on the baseline. */
function columnPath(x: number, w: number, yTop: number, yBase: number): string {
  const h = yBase - yTop;
  if (h <= 0 || w <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${yBase} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yBase} Z`;
}

function monthTitle(p: MonthPoint): string {
  return `${monthShortName(p.month)} ${p.year}${p.inProgress ? " (so far)" : ""}`;
}

export function TrendsChart({ title, series }: { title: string; series: MonthPoint[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = (w: number) => setWidth(Math.max(MIN_WIDTH, Math.floor(w)));
    measure(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const count = series.length;
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const slot = plotW / Math.max(1, count);
  const pairW = Math.min(slot * 0.72, MAX_PAIR_WIDTH);
  const barW = (pairW - PAIR_GAP) / 2;
  const hasActivity = series.some((p) => p.plannedCents !== 0 || p.spentCents !== 0);

  const axis = niceAxis(Math.max(0, ...series.map((p) => Math.max(p.plannedCents, p.spentCents))));
  const baseY = MARGIN.top + plotH;
  // Refunds larger than spending can make a month negative; those sit at the baseline.
  const y = (cents: number) => baseY - (Math.min(Math.max(cents, 0), axis.maxCents) / axis.maxCents) * plotH;
  const slotX = (i: number) => MARGIN.left + i * slot;
  const pairX = (i: number) => slotX(i) + (slot - pairW) / 2;

  const indexFromEvent = (clientX: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || plotW <= 0) return;
    const i = Math.floor((clientX - rect.left - MARGIN.left) / slot);
    setActive(Math.min(Math.max(i, 0), count - 1));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const current = active ?? count - 1;
    let next = current;
    if (e.key === "ArrowRight") next = Math.min(count - 1, current + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, current - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = count - 1;
    else if (e.key === "Escape") return setActive(null);
    else return;
    e.preventDefault();
    setActive(next);
  };

  if (!hasActivity) {
    return <p className="py-8 text-center text-sm text-ink-soft">Nothing planned or spent in these months yet.</p>;
  }

  const totalPlanned = series.reduce((sum, p) => sum + p.plannedCents, 0);
  const totalSpent = series.reduce((sum, p) => sum + p.spentCents, 0);
  const summary = `${title}: ${formatMoneyCents(totalSpent)} spent against ${formatMoneyCents(totalPlanned)} planned over ${count} months.`;
  // Label every month when they fit; otherwise every second one, always ending on the latest.
  const labelEvery = slot < 30 ? 2 : 1;
  const activePoint = active === null ? null : series[active];
  const activeCenter = active === null ? 0 : slotX(active) + slot / 2;
  const tooltipOnLeft = activeCenter > MARGIN.left + plotW * 0.55;

  return (
    // `viz-money` is the scope that defines the validated chart palette variables (globals.css).
    <div className="viz-money flex flex-col gap-3">
      <ul className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-ink-soft">
        <li className="inline-flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: PLANNED_COLOR }} />
          Planned
        </li>
        <li className="inline-flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SPENT_COLOR }} />
          Spent
        </li>
      </ul>

      <div
        ref={wrapRef}
        className="relative w-full select-none outline-none focus-visible:rounded-xl focus-visible:ring-2 focus-visible:ring-accent"
        tabIndex={0}
        role="group"
        aria-label={`${summary} Use the left and right arrow keys to read each month.`}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((a) => a ?? count - 1)}
        onBlur={() => setActive(null)}
        onPointerMove={(e) => indexFromEvent(e.clientX)}
        onPointerDown={(e) => indexFromEvent(e.clientX)}
        onPointerLeave={() => setActive(null)}
        onPointerCancel={() => setActive(null)}
        style={{ touchAction: "pan-y" }}
      >
        <svg width={width} height={HEIGHT} role="img" aria-label={summary} className="block overflow-visible">
          {axis.ticksCents.map((t) => (
            <g key={t}>
              <line
                x1={MARGIN.left}
                x2={MARGIN.left + plotW}
                y1={y(t)}
                y2={y(t)}
                style={{ stroke: t === 0 ? "var(--ink-soft)" : "var(--line)", strokeOpacity: t === 0 ? 0.45 : 1 }}
                strokeWidth={1}
              />
              <text x={MARGIN.left - 8} y={y(t) + 4} textAnchor="end" fontSize={11} style={{ fill: "var(--ink-soft)" }}>
                {formatAxisTick(t, axis.maxCents)}
              </text>
            </g>
          ))}

          {/* Hover band behind the active pair. */}
          {active !== null && (
            <rect x={slotX(active)} y={MARGIN.top} width={slot} height={plotH} style={{ fill: "var(--surface-2)" }} opacity={0.7} />
          )}

          {series.map((p, i) => (
            <g key={`${p.year}-${p.month}`}>
              <path d={columnPath(pairX(i), barW, y(p.plannedCents), baseY)} fill={PLANNED_COLOR} />
              <path
                d={columnPath(pairX(i) + barW + PAIR_GAP, barW, y(p.spentCents), baseY)}
                fill={SPENT_COLOR}
                opacity={p.inProgress ? 0.6 : 1}
              />
              {(count - 1 - i) % labelEvery === 0 && (
                <text
                  x={slotX(i) + slot / 2}
                  y={baseY + 19}
                  textAnchor="middle"
                  fontSize={11}
                  fontWeight={p.inProgress ? 700 : 400}
                  style={{ fill: p.inProgress ? "var(--ink)" : "var(--ink-soft)" }}
                  data-demo-keep
                >
                  {monthShortName(p.month)}
                </text>
              )}
            </g>
          ))}
        </svg>

        {activePoint && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute top-2 z-10 min-w-44 rounded-xl border border-line bg-card px-3 py-2 text-xs shadow-lg"
            style={{ left: activeCenter, transform: tooltipOnLeft ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}
          >
            <div className="mb-1 font-semibold text-ink-soft">{monthTitle(activePoint)}</div>
            <TooltipRow color={PLANNED_COLOR} value={formatMoneyCents(activePoint.plannedCents)} label="Planned" />
            <TooltipRow color={SPENT_COLOR} value={formatMoneyCents(activePoint.spentCents)} label="Spent" />
            {activePoint.plannedCents !== 0 && (
              <div className="mt-1 border-t border-line pt-1 text-ink-soft">
                {activePoint.spentCents > activePoint.plannedCents ? "Over by" : "Under by"}{" "}
                <span className="font-semibold text-ink">
                  {formatMoneyCents(Math.abs(activePoint.plannedCents - activePoint.spentCents))}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <details className="group text-sm">
        <summary className="cursor-pointer list-none text-xs font-semibold text-accent underline [&::-webkit-details-marker]:hidden">
          Show as table
        </summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[20rem] text-left text-xs">
            <caption className="pb-1 text-left text-ink-soft">{title}</caption>
            <thead>
              <tr className="text-ink-soft">
                <th className="py-1 pr-3 font-semibold">Month</th>
                <th className="py-1 pr-3 text-right font-semibold">Planned</th>
                <th className="py-1 pr-3 text-right font-semibold">Spent</th>
                <th className="py-1 text-right font-semibold">Difference</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {series.map((p) => {
                const diff = p.plannedCents - p.spentCents;
                return (
                  <tr key={`${p.year}-${p.month}`}>
                    <td className="py-1 pr-3 text-ink">{monthTitle(p)}</td>
                    <td className="py-1 pr-3 text-right tabular-nums text-ink">{formatMoneyCents(p.plannedCents)}</td>
                    <td className="py-1 pr-3 text-right tabular-nums text-ink">{formatMoneyCents(p.spentCents)}</td>
                    <td className="py-1 text-right tabular-nums text-ink">
                      {diff < 0 ? "−" : ""}
                      {formatMoneyCents(Math.abs(diff))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line font-semibold text-ink">
                <td className="py-1 pr-3">Total</td>
                <td className="py-1 pr-3 text-right tabular-nums">{formatMoneyCents(totalPlanned)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{formatMoneyCents(totalSpent)}</td>
                <td className="py-1 text-right tabular-nums">
                  {totalPlanned - totalSpent < 0 ? "−" : ""}
                  {formatMoneyCents(Math.abs(totalPlanned - totalSpent))}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </details>
    </div>
  );
}

function TooltipRow({ color, value, label }: { color: string; value: string; label: string }) {
  return (
    <div className="flex items-center gap-2 py-0.5">
      <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: color }} />
      <span className="font-semibold text-ink">{value}</span>
      <span className="text-ink-soft">{label}</span>
    </div>
  );
}
