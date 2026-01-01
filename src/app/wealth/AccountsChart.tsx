"use client";

/**
 * "Balance by Account": a stacked area chart. Every account is a colored band stacked on
 * the others, so the top edge is the total held and each band's thickness is that
 * account's piece, over time. A switch flips between dollars and percent of the total
 * (every day scaled to 100%, which shows each account's share rather than its size).
 *
 * Same conventions as the Net Worth History chart above it: a step edge (balances change
 * in jumps), range buttons, hairline grid, a crosshair that snaps to the day via pointer,
 * touch or arrow keys, a tooltip, and a table view. Multi-series rules on top of that:
 *   - each account keeps its own palette color for good (slots come from the account's
 *     name, see composition.ts), so a balance change never repaints the others;
 *   - a legend names every band in stack order, bottom to top;
 *   - 1.5px surface-colored edges separate touching bands;
 *   - the tooltip lists every account's amount and share for the day, plus the total.
 */
import { useEffect, useRef, useState } from "react";
import { formatAxisTick, formatMoneyCents, niceAxis } from "@/server/budget/moneyFlowSeries";
import { sliceRange, type WealthRange } from "@/server/wealth/chartAxis";
import { sharePercent, stackDays, type StackMode } from "@/server/wealth/stack";
import type { WealthDay } from "@/server/wealth/wealthSeries";

const HEIGHT = 260;
const MARGIN = { top: 14, right: 16, bottom: 30, left: 54 };
const MIN_WIDTH = 280;
const SHARE_TICKS = [0, 25, 50, 75, 100];

const RANGES: ReadonlyArray<{ key: WealthRange; label: string }> = [
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
  { key: "all", label: "All" },
];
const MODES: ReadonlyArray<{ key: StackMode; label: string; aria: string }> = [
  { key: "amount", label: "$", aria: "Dollars" },
  { key: "share", label: "%", aria: "Percent of total" },
];

export interface ChartAccount {
  id: string;
  name: string;
  /** Palette slot 1..6, or null for the neutral (an account past the palette). */
  slot: number | null;
}

const colorOf = (a: ChartAccount) => (a.slot ? `var(--viz-${a.slot})` : "var(--viz-other)");

function shortDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function AccountsChart({ days, accounts }: { days: WealthDay[]; accounts: ChartAccount[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  const [range, setRange] = useState<WealthRange>("90d");
  const [mode, setMode] = useState<StackMode>("amount");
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

  if (days.length < 2 || accounts.length === 0) {
    return <p className="py-8 text-center text-sm text-ink-soft">No history yet.</p>;
  }

  // Stack in palette-slot order (the order of the legend, bottom to top), so a band's place never
  // shuffles as balances change.
  const ordered = [...accounts].sort(
    (p, q) => (p.slot ?? 99) - (q.slot ?? 99) || p.name.localeCompare(q.name),
  );
  const slice = sliceRange(days, range);
  const n = slice.length;
  const lastIdx = n - 1;
  const { layers, totalsCents } = stackDays(slice, ordered.map((a) => a.id), mode);

  const axis =
    mode === "share"
      ? { maxCents: 100, ticksCents: SHARE_TICKS }
      : niceAxis(Math.max(...totalsCents, 0));
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const x = (i: number) => MARGIN.left + (n === 1 ? 0 : (i / (n - 1)) * plotW);
  const y = (v: number) => MARGIN.top + plotH - (Math.min(Math.max(v, 0), axis.maxCents) / axis.maxCents) * plotH;
  const tickLabel = (t: number) => (mode === "share" ? `${t}%` : formatAxisTick(t, axis.maxCents));

  // A band's outline: the top edge stepped forward, then the bottom edge stepped back.
  const bandPath = (lower: number[], upper: number[]) => {
    let d = `M ${x(0)} ${y(upper[0])}`;
    for (let i = 1; i < n; i++) d += ` H ${x(i)} V ${y(upper[i])}`;
    d += ` V ${y(lower[n - 1])}`;
    for (let i = n - 1; i >= 1; i--) d += ` H ${x(i - 1)} V ${y(lower[i - 1])}`;
    return `${d} Z`;
  };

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

  const activeIdx = active !== null && active <= lastIdx ? active : null;
  const activeDay = activeIdx === null ? null : slice[activeIdx];
  const activeX = activeIdx === null ? 0 : x(activeIdx);
  const tooltipOnLeft = activeX > MARGIN.left + plotW * 0.55;
  const lastTotal = totalsCents[lastIdx];
  const summary = `Balance by account on ${shortDay(slice[lastIdx].day)}, total ${formatMoneyCents(lastTotal)}: ${ordered
    .map((a) => `${a.name} ${sharePercent(slice[lastIdx].byAccount[a.id] ?? 0, lastTotal)}%`)
    .join(", ")}.`;

  const pill = (on: boolean) =>
    `rounded-full border-2 px-3 py-1 text-xs font-bold ${
      on ? "border-accent bg-accent-soft text-accent" : "border-line text-ink-soft"
    }`;

  return (
    <div className="viz-money flex flex-col gap-3">
      {/* Filters in one row above the chart: time range, and dollars vs percent. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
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
              className={pill(range === r.key)}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Show as" className="flex gap-1.5">
          {MODES.map((m) => (
            <button
              key={m.key}
              type="button"
              aria-pressed={mode === m.key}
              aria-label={m.aria}
              onClick={() => setMode(m.key)}
              className={`${pill(mode === m.key)} min-w-9`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Legend: a swatch per band, in stack order (bottom to top). */}
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-ink-soft">
        {ordered.map((a) => (
          <li key={a.id} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: colorOf(a) }} />
            {a.name}
          </li>
        ))}
      </ul>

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
                style={{ stroke: t === 0 ? "var(--ink-soft)" : "var(--line)", strokeOpacity: t === 0 ? 0.45 : 1 }}
                strokeWidth={1}
              />
              <text x={MARGIN.left - 8} y={y(t) + 4} textAnchor="end" fontSize={11} style={{ fill: "var(--ink-soft)" }}>
                {tickLabel(t)}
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

          {layers.map((layer, k) => (
            <path
              key={layer.id}
              d={bandPath(layer.lower, layer.upper)}
              fill={colorOf(ordered[k])}
              style={{ stroke: "var(--card)" }}
              strokeWidth={1.5}
              strokeLinejoin="round"
            />
          ))}

          {activeDay && activeIdx !== null && (
            <line
              x1={activeX}
              x2={activeX}
              y1={MARGIN.top}
              y2={MARGIN.top + plotH}
              style={{ stroke: "var(--ink)" }}
              strokeWidth={1}
              strokeOpacity={0.6}
              pointerEvents="none"
            />
          )}
        </svg>

        {activeDay && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute top-2 z-10 min-w-56 rounded-xl border border-line bg-card px-3 py-2 text-xs shadow-lg"
            style={{ left: activeX, transform: tooltipOnLeft ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}
          >
            <div className="mb-1 font-semibold text-ink-soft">{shortDay(activeDay.day)}</div>
            <div className="flex flex-col gap-0.5">
              {[...ordered]
                .sort((p, q) => (activeDay.byAccount[q.id] ?? 0) - (activeDay.byAccount[p.id] ?? 0))
                .map((a) => {
                  const v = activeDay.byAccount[a.id] ?? 0;
                  return (
                    <div key={a.id} className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: colorOf(a) }} />
                      <span className="truncate text-ink-soft">{a.name}</span>
                      <span className="ml-auto pl-3 font-semibold tabular-nums text-ink">
                        {mode === "share" ? `${sharePercent(v, totalsCents[activeIdx as number])}%` : formatMoneyCents(v)}
                      </span>
                    </div>
                  );
                })}
            </div>
            <div className="mt-1 flex justify-between gap-4 border-t border-line pt-1 text-ink-soft">
              <span>Total</span>
              <span className="font-semibold tabular-nums text-ink">{formatMoneyCents(totalsCents[activeIdx as number])}</span>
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
            <caption className="pb-1 text-left text-ink-soft">Balance by account, by day</caption>
            <thead>
              <tr className="text-ink-soft">
                <th className="py-1 pr-3 font-semibold">Day</th>
                {ordered.map((a) => (
                  <th key={a.id} className="py-1 pr-3 text-right font-semibold">
                    {a.name}
                  </th>
                ))}
                <th className="py-1 text-right font-semibold">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {[...slice].reverse().map((d, r) => {
                const total = totalsCents[n - 1 - r];
                return (
                  <tr key={d.day}>
                    <td className="py-1 pr-3 text-ink">{shortDay(d.day)}</td>
                    {ordered.map((a) => (
                      <td key={a.id} className="py-1 pr-3 text-right tabular-nums text-ink">
                        {mode === "share"
                          ? `${sharePercent(d.byAccount[a.id] ?? 0, total)}%`
                          : formatMoneyCents(Math.max(0, d.byAccount[a.id] ?? 0))}
                      </td>
                    ))}
                    <td className="py-1 text-right tabular-nums text-ink">{formatMoneyCents(total)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
