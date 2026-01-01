"use client";

/**
 * "Money in & out" (docs/DESIGN.md §10.8): running totals through the month, two
 * lines on ONE axis — money in (steps up on paydays) and money out (climbs as you
 * spend). The space between them is what is left of what came in.
 *
 * Built to the data-viz guidance used across the app:
 *   - Step lines, because both change in jumps (a deposit lands, a charge posts),
 *     not smoothly.
 *   - Blue = in, orange = out: validated as a pair against the card surface in
 *     light and dark (see globals.css), and never the only identity channel — a
 *     legend, selective end labels, and the table view carry it too.
 *   - A legend (two series), end labels only (never a number on every point), and
 *     recessive hairline gridlines. Axis and label text wear text tokens, never the
 *     series colors.
 *   - Hover/touch/keyboard: a crosshair snaps to the nearest day and one tooltip
 *     lists both series. The whole plot is the hit target, not the 2px line.
 *   - A table view with the same numbers, so nothing depends on the tooltip.
 *
 * The SVG is drawn at the container's real pixel width (so text stays readable on
 * a phone) rather than scaled from a fixed viewBox.
 */
import { useEffect, useRef, useState } from "react";
import {
  cumulativeFlow,
  dayFromPosition,
  formatAxisTick,
  formatDollarsWhole,
  formatMoneyCents,
  niceAxis,
  type MoneyFlowDay,
} from "@/server/budget/moneyFlowSeries";

const HEIGHT = 240; // includes the x-axis band, so the card never needs its own scroll
const MARGIN = { top: 14, right: 60, bottom: 30, left: 54 };
const MIN_WIDTH = 280;
const TICK_DAYS = [1, 8, 15, 22, 29];

const IN_COLOR = "var(--viz-in)";
const OUT_COLOR = "var(--viz-out)";

export function MoneyFlowChart({
  year,
  throughDay,
  days,
  monthName,
}: {
  year: number;
  /** The last day with data: today in the current month, else the month's last day. */
  throughDay: number;
  days: MoneyFlowDay[];
  monthName: string;
}) {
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

  const daysInMonth = days.length;
  const points = cumulativeFlow(days, throughDay);
  const last = points[points.length - 1] ?? { day: 1, inCents: 0, outCents: 0 };
  const hasActivity = points.some((p) => p.inCents !== 0 || p.outCents !== 0);

  if (!hasActivity) {
    return (
      <p className="py-8 text-center text-sm text-ink-soft">
        No money in or out recorded for {monthName} yet.
      </p>
    );
  }

  const axis = niceAxis(Math.max(...points.map((p) => Math.max(p.inCents, p.outCents))));
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const x = (day: number) => MARGIN.left + (daysInMonth === 1 ? 0 : ((day - 1) / (daysInMonth - 1)) * plotW);
  // Negative running totals (refunds bigger than spending) are plotted at the baseline.
  const y = (cents: number) => MARGIN.top + plotH - (Math.min(Math.max(cents, 0), axis.maxCents) / axis.maxCents) * plotH;

  const stepPath = (key: "inCents" | "outCents") => {
    let d = `M ${x(1)} ${y(0)}`;
    for (const p of points) d += ` H ${x(p.day)} V ${y(p[key])}`;
    return d;
  };

  // End labels: only when the two ends are far enough apart not to collide. When
  // they converge, the legend, tooltip and table carry the values (never nudge
  // labels apart, which detaches them from their lines).
  const endsSeparate = Math.abs(y(last.inCents) - y(last.outCents)) >= 14;

  const activePoint = active === null ? null : points.find((p) => p.day === active) ?? null;
  const activeDay = active === null ? null : days.find((d) => d.day === active) ?? null;

  const dayFromEvent = (clientX: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || plotW <= 0) return;
    const fraction = (clientX - rect.left - MARGIN.left) / plotW;
    setActive(dayFromPosition(fraction, daysInMonth, throughDay));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const current = active ?? throughDay;
    let next = current;
    if (e.key === "ArrowRight") next = Math.min(throughDay, current + 1);
    else if (e.key === "ArrowLeft") next = Math.max(1, current - 1);
    else if (e.key === "Home") next = 1;
    else if (e.key === "End") next = throughDay;
    else if (e.key === "Escape") return setActive(null);
    else return;
    e.preventDefault();
    setActive(next);
  };

  const summary =
    `${monthName} ${year}: ${formatMoneyCents(last.inCents)} money in and ${formatMoneyCents(last.outCents)} money out through day ${last.day}.`;
  const activeTitle = active === null ? "" : `${monthName.slice(0, 3)} ${active}`;
  const activeX = active === null ? 0 : x(active);
  const tooltipOnLeft = activeX > MARGIN.left + plotW * 0.55;
  const tableRows = days.filter((d) => d.day <= throughDay && (d.inCents !== 0 || d.outCents !== 0));

  return (
    <div className="viz-money flex flex-col gap-3">
      {/* Legend: line keys mirror the marks. */}
      <ul className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-ink-soft">
        <li className="inline-flex items-center gap-2">
          <span className="h-[2px] w-4 rounded-full" style={{ background: IN_COLOR }} />
          Money in
        </li>
        <li className="inline-flex items-center gap-2">
          <span className="h-[2px] w-4 rounded-full" style={{ background: OUT_COLOR }} />
          Money out
        </li>
        <li>Running total for the month</li>
      </ul>

      <div
        ref={wrapRef}
        className="relative w-full select-none outline-none focus-visible:rounded-xl focus-visible:ring-2 focus-visible:ring-accent"
        tabIndex={0}
        role="group"
        aria-label={`${summary} Use the left and right arrow keys to read each day.`}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((a) => a ?? throughDay)}
        onBlur={() => setActive(null)}
        onPointerMove={(e) => dayFromEvent(e.clientX)}
        onPointerDown={(e) => dayFromEvent(e.clientX)}
        onPointerLeave={() => setActive(null)}
        onPointerCancel={() => setActive(null)}
        style={{ touchAction: "pan-y" }}
      >
        <svg width={width} height={HEIGHT} role="img" aria-label={summary} className="block overflow-visible">
          {/* Gridlines + y ticks: hairline, solid, recessive. */}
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
          {TICK_DAYS.filter((d) => d <= daysInMonth).map((d) => (
            <text key={d} x={x(d)} y={MARGIN.top + plotH + 19} textAnchor="middle" fontSize={11} style={{ fill: "var(--ink-soft)" }} data-demo-keep>
              {d}
            </text>
          ))}

          {/* The two series. 2px lines, round joins. */}
          <path d={stepPath("outCents")} fill="none" stroke={OUT_COLOR} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <path d={stepPath("inCents")} fill="none" stroke={IN_COLOR} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

          {/* End markers (>= 8px) with a 2px surface ring so they stay legible where they overlap a line. */}
          {(
            [
              ["inCents", IN_COLOR],
              ["outCents", OUT_COLOR],
            ] as const
          ).map(([key, color]) => (
            <circle key={key} cx={x(last.day)} cy={y(last[key])} r={4} fill={color} style={{ stroke: "var(--card)" }} strokeWidth={2} />
          ))}

          {/* Selective direct labels: each series' end value, when they don't collide. */}
          {endsSeparate &&
            (
              [
                ["inCents", "In"],
                ["outCents", "Out"],
              ] as const
            ).map(([key, label]) => (
              <text
                key={key}
                x={x(last.day) + 9}
                y={y(last[key]) + 4}
                fontSize={11}
                fontWeight={600}
                style={{ fill: "var(--ink)" }}
              >
                <title>{`${label}: ${formatMoneyCents(last[key])}`}</title>
                {formatDollarsWhole(last[key])}
              </text>
            ))}

          {/* Crosshair: finds the day; both series get a marker on it. */}
          {activePoint && (
            <g pointerEvents="none">
              <line x1={x(activePoint.day)} x2={x(activePoint.day)} y1={MARGIN.top} y2={MARGIN.top + plotH} style={{ stroke: "var(--ink-soft)" }} strokeWidth={1} strokeOpacity={0.5} />
              <circle cx={x(activePoint.day)} cy={y(activePoint.outCents)} r={4} fill={OUT_COLOR} style={{ stroke: "var(--card)" }} strokeWidth={2} />
              <circle cx={x(activePoint.day)} cy={y(activePoint.inCents)} r={4} fill={IN_COLOR} style={{ stroke: "var(--card)" }} strokeWidth={2} />
            </g>
          )}
        </svg>

        {/* One tooltip, every series. Values lead; the names follow. Line keys, not boxes. */}
        {activePoint && activeDay && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute top-2 z-10 min-w-40 rounded-xl border border-line bg-card px-3 py-2 text-xs shadow-lg"
            style={{ left: activeX, transform: tooltipOnLeft ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}
          >
            <div className="mb-1 font-semibold text-ink-soft">{activeTitle}</div>
            <TooltipRow color={IN_COLOR} value={formatMoneyCents(activePoint.inCents)} label="Money in" delta={activeDay.inCents} />
            <TooltipRow color={OUT_COLOR} value={formatMoneyCents(activePoint.outCents)} label="Money out" delta={activeDay.outCents} />
            <div className="mt-1 border-t border-line pt-1 text-ink-soft">
              Net{" "}
              <span className="font-semibold text-ink">
                {activePoint.inCents - activePoint.outCents < 0 ? "−" : ""}
                {formatMoneyCents(Math.abs(activePoint.inCents - activePoint.outCents))}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Table view: the same numbers without hovering. */}
      <details className="group text-sm">
        <summary className="cursor-pointer list-none text-xs font-semibold text-accent underline [&::-webkit-details-marker]:hidden">
          Show as table
        </summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[20rem] text-left text-xs">
            <caption className="pb-1 text-left text-ink-soft">
              Money in and out by day, {monthName} {year}
            </caption>
            <thead>
              <tr className="text-ink-soft">
                <th className="py-1 pr-3 font-semibold">Day</th>
                <th className="py-1 pr-3 text-right font-semibold">In</th>
                <th className="py-1 pr-3 text-right font-semibold">Out</th>
                <th className="py-1 text-right font-semibold">Running net</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {tableRows.map((d) => {
                const point = points.find((p) => p.day === d.day)!;
                const net = point.inCents - point.outCents;
                return (
                  <tr key={d.day}>
                    <td className="py-1 pr-3 text-ink">
                      {monthName.slice(0, 3)} {d.day}
                    </td>
                    <td className="py-1 pr-3 text-right tabular-nums text-ink">{d.inCents ? formatMoneyCents(d.inCents) : "—"}</td>
                    <td className="py-1 pr-3 text-right tabular-nums text-ink">{d.outCents ? formatMoneyCents(d.outCents) : "—"}</td>
                    <td className="py-1 text-right tabular-nums text-ink">
                      {net < 0 ? "−" : ""}
                      {formatMoneyCents(Math.abs(net))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line font-semibold text-ink">
                <td className="py-1 pr-3">Total</td>
                <td className="py-1 pr-3 text-right tabular-nums">{formatMoneyCents(last.inCents)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{formatMoneyCents(last.outCents)}</td>
                <td className="py-1 text-right tabular-nums">
                  {last.inCents - last.outCents < 0 ? "−" : ""}
                  {formatMoneyCents(Math.abs(last.inCents - last.outCents))}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </details>
    </div>
  );
}

function TooltipRow({ color, value, label, delta }: { color: string; value: string; label: string; delta: number }) {
  return (
    <div className="flex items-center gap-2 py-0.5">
      <span className="h-[2px] w-3 shrink-0 rounded-full" style={{ background: color }} />
      <span className="font-semibold text-ink">{value}</span>
      <span className="text-ink-soft">{label}</span>
      {delta !== 0 && (
        <span className="ml-auto pl-2 text-ink-soft">
          {delta > 0 ? "+" : "−"}
          {formatDollarsWhole(Math.abs(delta))} that day
        </span>
      )}
    </div>
  );
}
