"use client";

/**
 * "How it's growing" (docs/DESIGN.md §10.10): net worth by day, one line on one
 * axis. Same chart conventions as Money in & out: a 2px step line (balances change
 * in jumps), one series so one color slot and no legend box, a selective end label,
 * hairline grid, a crosshair that snaps to the day (pointer, touch, arrow keys), and
 * a table twin. The axis hugs the data rather than starting at zero, because net
 * worth is a level and a $900 move on $48,000 would otherwise be invisible.
 * The tooltip also splits the day's total by account, so "where did it go" is one hover.
 */
import { useEffect, useRef, useState } from "react";
import { formatDollarsWhole, formatMoneyCents } from "@/server/budget/moneyFlowSeries";
import {
  formatWealthTick,
  growthCents,
  niceRangeAxis,
  sliceRange,
  type WealthRange,
} from "@/server/wealth/chartAxis";
import type { WealthDay } from "@/server/wealth/wealthSeries";

const HEIGHT = 240;
const MARGIN = { top: 14, right: 64, bottom: 30, left: 54 };
const MIN_WIDTH = 280;
const COLOR = "var(--viz-in)";

const RANGES: ReadonlyArray<{ key: WealthRange; label: string }> = [
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
  { key: "all", label: "All" },
];

function signed(cents: number): string {
  return `${cents < 0 ? "−" : ""}${formatMoneyCents(Math.abs(cents))}`;
}

function shortDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function WealthChart({
  days,
  accounts,
}: {
  days: WealthDay[];
  accounts: { id: string; name: string }[];
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  const [range, setRange] = useState<WealthRange>("90d");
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

  const slice = sliceRange(days, range);
  const growth = growthCents(slice);

  if (days.length < 2) {
    return <p className="py-8 text-center text-sm text-ink-soft">History appears here once there is more than a day of data.</p>;
  }

  const nets = slice.map((d) => d.netCents);
  const axis = niceRangeAxis(Math.min(...nets), Math.max(...nets));
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const n = slice.length;
  const x = (i: number) => MARGIN.left + (n === 1 ? 0 : (i / (n - 1)) * plotW);
  const y = (cents: number) => MARGIN.top + plotH - ((cents - axis.minCents) / (axis.maxCents - axis.minCents)) * plotH;

  let path = `M ${x(0)} ${y(slice[0].netCents)}`;
  for (let i = 1; i < n; i++) path += ` H ${x(i)} V ${y(slice[i].netCents)}`;

  const lastIdx = n - 1;
  const last = slice[lastIdx];
  const xTickIdx = Array.from(new Set([0, Math.round(lastIdx / 3), Math.round((2 * lastIdx) / 3), lastIdx]));

  const indexFromEvent = (clientX: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || plotW <= 0) return;
    const fraction = (clientX - rect.left - MARGIN.left) / plotW;
    setActive(Math.min(Math.max(Math.round(fraction * (n - 1)), 0), n - 1));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const current = active ?? lastIdx;
    let next = current;
    if (e.key === "ArrowRight") next = Math.min(lastIdx, current + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, current - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = lastIdx;
    else if (e.key === "Escape") return setActive(null);
    else return;
    e.preventDefault();
    setActive(next);
  };

  // A range switch can shorten the slice below the highlighted index.
  const activeDay = active === null || active > lastIdx ? null : slice[active];
  const activeIdx = activeDay ? (active as number) : null;
  const activeX = activeIdx === null ? 0 : x(activeIdx);
  const tooltipOnLeft = activeX > MARGIN.left + plotW * 0.55;
  const summary = `Net worth ${signed(last.netCents)} on ${shortDay(last.day)}, ${growth < 0 ? "down" : "up"} ${formatMoneyCents(Math.abs(growth))} since ${shortDay(slice[0].day)}.`;

  return (
    <div className="viz-money flex flex-col gap-3">
      {/* Range filter: one row above the chart. */}
      <div role="group" aria-label="Time range" className="flex gap-1.5">
        {RANGES.map((r) => (
          <button
            key={r.key}
            type="button"
            aria-pressed={range === r.key}
            onClick={() => {
              setRange(r.key);
              setActive(null);
            }}
            className={`rounded-full border-2 px-3 py-1 text-xs font-bold ${
              range === r.key ? "border-accent bg-accent-soft text-accent" : "border-line text-ink-soft"
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      <div
        ref={wrapRef}
        className="relative w-full select-none outline-none focus-visible:rounded-xl focus-visible:ring-2 focus-visible:ring-accent"
        tabIndex={0}
        role="group"
        aria-label={`${summary} Use the left and right arrow keys to read each day.`}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((a) => a ?? lastIdx)}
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
                style={{ stroke: "var(--line)" }}
                strokeWidth={1}
              />
              <text x={MARGIN.left - 8} y={y(t) + 4} textAnchor="end" fontSize={11} style={{ fill: "var(--ink-soft)" }}>
                {formatWealthTick(t, axis)}
              </text>
            </g>
          ))}
          {xTickIdx.map((i) => (
            <text
              key={i}
              x={x(i)}
              y={MARGIN.top + plotH + 19}
              textAnchor={i === 0 ? "start" : i === lastIdx ? "end" : "middle"}
              fontSize={11}
              style={{ fill: "var(--ink-soft)" }}
            >
              {shortDay(slice[i].day)}
            </text>
          ))}

          <path d={path} fill="none" stroke={COLOR} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(lastIdx)} cy={y(last.netCents)} r={4} fill={COLOR} style={{ stroke: "var(--card)" }} strokeWidth={2} />
          <text x={x(lastIdx) + 9} y={y(last.netCents) + 4} fontSize={11} fontWeight={600} style={{ fill: "var(--ink)" }}>
            <title>{signed(last.netCents)}</title>
            {formatDollarsWhole(last.netCents)}
          </text>

          {activeDay && activeIdx !== null && (
            <g pointerEvents="none">
              <line x1={activeX} x2={activeX} y1={MARGIN.top} y2={MARGIN.top + plotH} style={{ stroke: "var(--ink-soft)" }} strokeWidth={1} strokeOpacity={0.5} />
              <circle cx={activeX} cy={y(activeDay.netCents)} r={4} fill={COLOR} style={{ stroke: "var(--card)" }} strokeWidth={2} />
            </g>
          )}
        </svg>

        {activeDay && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute top-2 z-10 min-w-48 rounded-xl border border-line bg-card px-3 py-2 text-xs shadow-lg"
            style={{ left: activeX, transform: tooltipOnLeft ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}
          >
            <div className="mb-1 font-semibold text-ink-soft">{shortDay(activeDay.day)}</div>
            <div className="flex items-center gap-2 py-0.5">
              <span className="h-[2px] w-3 shrink-0 rounded-full" style={{ background: COLOR }} />
              <span className="font-semibold text-ink">{signed(activeDay.netCents)}</span>
              <span className="text-ink-soft">Net worth</span>
            </div>
            <div className="mt-1 flex flex-col gap-0.5 border-t border-line pt-1">
              {accounts.map((a) => (
                <div key={a.id} className="flex justify-between gap-4 text-ink-soft">
                  <span className="truncate">{a.name}</span>
                  <span className="tabular-nums text-ink">{signed(activeDay.byAccount[a.id] ?? 0)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <details className="group text-sm">
        <summary className="cursor-pointer list-none text-xs font-semibold text-accent underline [&::-webkit-details-marker]:hidden">
          Show as table
        </summary>
        <div className="mt-2 max-h-72 overflow-auto">
          <table className="w-full min-w-[20rem] text-left text-xs">
            <caption className="pb-1 text-left text-ink-soft">Net worth by day</caption>
            <thead>
              <tr className="text-ink-soft">
                <th className="py-1 pr-3 font-semibold">Day</th>
                <th className="py-1 text-right font-semibold">Net worth</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {[...slice].reverse().map((d) => (
                <tr key={d.day}>
                  <td className="py-1 pr-3 text-ink">{shortDay(d.day)}</td>
                  <td className="py-1 text-right tabular-nums text-ink">{signed(d.netCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
