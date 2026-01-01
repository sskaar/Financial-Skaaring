"use client";

import { Search, SlidersHorizontal, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  activeFilterCount,
  EMPTY_FILTERS,
  filtersToQuery,
  isIsoDay,
  KINDS,
  type KindFilter,
  type RangePreset,
  type TransactionFilters,
} from "@/server/transactions/filters";
import type { FilterOptions } from "@/server/transactions/list";
import { Switch } from "../Switch";

const RANGE_CHIPS: ReadonlyArray<{ value: RangePreset; label: string }> = [
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "3-months", label: "Last 90 days" },
  { value: "this-year", label: "This year" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];

const KIND_LABELS: Record<KindFilter, string> = {
  all: "All",
  spending: "Spending",
  income: "Income",
  transfer: "Transfers",
};

const FLAGS: ReadonlyArray<{ key: "needsReview" | "pending" | "excluded" | "hasReceipt"; label: string }> = [
  { key: "needsReview", label: "Needs review" },
  { key: "pending", label: "Pending" },
  { key: "excluded", label: "Kept out of budget" },
  { key: "hasReceipt", label: "Has receipt" },
];

export function FilterBar({ filters, options }: { filters: TransactionFilters; options: FilterOptions }) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();
  const [q, setQ] = useState(filters.q);
  const [panelOpen, setPanelOpen] = useState(false);

  function push(next: TransactionFilters) {
    const query = filtersToQuery(next);
    startTransition(() => {
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    });
  }

  // The search box is applied after a short pause so each keystroke is not a page load. The effect
  // only runs for what was typed, so a filter change made at the same moment is never overwritten.
  useEffect(() => {
    if (q.trim() === filters.q) return;
    const timer = window.setTimeout(() => push({ ...filters, q: q.trim() }), 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  function update(partial: Partial<TransactionFilters>) {
    push({ ...filters, q: q.trim(), ...partial });
  }

  function clearAll() {
    setQ("");
    push({ ...EMPTY_FILTERS, range: filters.range, from: filters.from, to: filters.to });
  }

  const activeCount = activeFilterCount(filters);
  const group = options.groups.find((g) => g.name === filters.group);
  const accountName = options.accounts.find((a) => a.id === filters.accountId)?.name ?? "Account";

  const chips: { key: string; label: string; clear: () => void }[] = [];
  if (filters.accountId) chips.push({ key: "account", label: accountName, clear: () => update({ accountId: "" }) });
  if (filters.group) {
    chips.push({
      key: "group",
      label: filters.line ? `${filters.group} · ${filters.line}` : filters.group,
      clear: () => update({ group: "", line: "" }),
    });
  }
  if (filters.kind !== "all") chips.push({ key: "kind", label: KIND_LABELS[filters.kind], clear: () => update({ kind: "all" }) });
  for (const flag of FLAGS) {
    if (filters[flag.key]) chips.push({ key: flag.key, label: flag.label, clear: () => update({ [flag.key]: false }) });
  }

  return (
    <div className="sticky top-0 z-10 -mx-4 flex flex-col gap-2.5 bg-surface px-4 pb-2.5 pt-2">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search
            size={16}
            strokeWidth={2}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft"
          />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search transactions"
            aria-label="Search transactions"
            className="input w-full pl-9"
          />
        </div>
        <button
          type="button"
          onClick={() => setPanelOpen(true)}
          className="btn btn-secondary relative shrink-0"
          aria-label="Filters"
        >
          <SlidersHorizontal size={16} strokeWidth={2} />
          Filters
          {activeCount > 0 && (
            <span className="ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-xs font-bold text-white">
              {activeCount}
            </span>
          )}
        </button>
      </div>

      <div
        className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="group"
        aria-label="Date range"
      >
        {RANGE_CHIPS.map((chip) => {
          const selected = filters.range === chip.value;
          return (
            <button
              key={chip.value}
              type="button"
              aria-pressed={selected}
              onClick={() => update({ range: chip.value })}
              className={`shrink-0 rounded-full border-2 px-3 py-1 text-sm font-semibold transition-colors motion-reduce:transition-none ${
                selected ? "border-accent bg-accent-soft text-accent" : "border-line bg-card text-ink-soft"
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {filters.range === "custom" && (
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs text-ink-soft">
            From
            <input
              type="date"
              className="input"
              value={filters.from}
              onChange={(e) => update({ from: isIsoDay(e.target.value) ? e.target.value : "" })}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-soft">
            To
            <input
              type="date"
              className="input"
              value={filters.to}
              onChange={(e) => update({ to: isIsoDay(e.target.value) ? e.target.value : "" })}
            />
          </label>
        </div>
      )}

      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {chips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.clear}
              aria-label={`Remove filter ${chip.label}`}
              className="inline-flex items-center gap-1 rounded-full bg-surface-2 py-1 pl-3 pr-2 text-xs font-semibold text-ink"
            >
              {chip.label}
              <X size={13} strokeWidth={2.5} />
            </button>
          ))}
          <button type="button" onClick={clearAll} className="text-xs font-semibold text-accent">
            Clear all
          </button>
        </div>
      )}

      <div
        className={`absolute inset-x-4 bottom-0 h-0.5 overflow-hidden rounded-full bg-accent transition-opacity motion-reduce:transition-none ${
          isPending ? "opacity-100" : "opacity-0"
        }`}
        role="progressbar"
        aria-hidden={!isPending}
        aria-label="Loading"
      />

      {panelOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center"
          onClick={() => setPanelOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Filters"
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[88vh] w-full max-w-lg flex-col gap-5 overflow-y-auto rounded-t-3xl bg-surface p-5 sm:rounded-3xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-extrabold text-ink">Filters</h2>
              <button type="button" onClick={() => setPanelOpen(false)} className="btn-icon" aria-label="Close filters">
                <X size={18} strokeWidth={2.5} />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3">
              <label className="flex flex-col gap-1 text-sm text-ink-soft">
                Account
                <select className="input" value={filters.accountId} onChange={(e) => update({ accountId: e.target.value })}>
                  <option value="">All accounts</option>
                  {options.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-sm text-ink-soft">
                Category
                <select
                  className="input"
                  value={filters.group}
                  onChange={(e) => update({ group: e.target.value, line: "" })}
                >
                  <option value="">All categories</option>
                  {options.groups.map((g) => (
                    <option key={g.name} value={g.name}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>

              {group && (
                <label className="flex flex-col gap-1 text-sm text-ink-soft">
                  Line
                  <select className="input" value={filters.line} onChange={(e) => update({ line: e.target.value })}>
                    <option value="">All of {group.name}</option>
                    {group.lines.map((line) => (
                      <option key={line} value={line}>
                        {line}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-sm text-ink-soft">Type</span>
              <div className="grid grid-cols-4 gap-2" role="group" aria-label="Type">
                {KINDS.map((kind) => {
                  const selected = filters.kind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => update({ kind })}
                      className={`rounded-xl border-2 px-1 py-2 text-xs font-bold ${
                        selected ? "border-accent bg-accent-soft text-accent" : "border-line bg-card text-ink-soft"
                      }`}
                    >
                      {KIND_LABELS[kind]}
                    </button>
                  );
                })}
              </div>
            </div>

            <ul className="flex flex-col divide-y divide-line rounded-2xl border-2 border-line bg-card">
              {FLAGS.map((flag) => (
                <li key={flag.key} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <span className="text-sm font-semibold text-ink">{flag.label}</span>
                  <Switch checked={filters[flag.key]} onChange={(next) => update({ [flag.key]: next })} label={flag.label} />
                </li>
              ))}
            </ul>

            <div className="flex items-center justify-between gap-3">
              <button type="button" onClick={clearAll} className="btn btn-secondary">
                Clear all
              </button>
              <button type="button" onClick={() => setPanelOpen(false)} className="btn btn-primary">
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
