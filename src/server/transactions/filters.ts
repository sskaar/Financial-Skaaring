/**
 * Transactions screen filters (docs/DESIGN.md §10.12). Pure: no database, no React, so the URL
 * parsing, the date windows and the Prisma `where` are all unit-tested and a Client Component can
 * import the types.
 *
 * Every filter lives in the URL's query string, so a view can be bookmarked and the back button
 * works. Defaults are omitted from the URL to keep it short.
 *
 * Dates are America/Chicago calendar days stored as UTC midnight (dateUtils.ts), so a window is a
 * half-open [start, end) pair of UTC-midnight dates compared against `Transaction.postedDate`.
 */

export const RANGE_PRESETS = ["this-month", "last-month", "3-months", "this-year", "all", "custom"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];

export const KINDS = ["all", "spending", "income", "transfer"] as const;
export type KindFilter = (typeof KINDS)[number];

export const DEFAULT_RANGE: RangePreset = "3-months";

export interface TransactionFilters {
  /** Free text: description, merchant, note, or an amount like 12.50. */
  q: string;
  range: RangePreset;
  /** "YYYY-MM-DD", only meaningful when range is "custom". */
  from: string;
  to: string;
  accountId: string;
  /** Budget group name, and optionally one line in it. */
  group: string;
  line: string;
  kind: KindFilter;
  needsReview: boolean;
  pending: boolean;
  excluded: boolean;
  hasReceipt: boolean;
}

export const EMPTY_FILTERS: TransactionFilters = {
  q: "",
  range: DEFAULT_RANGE,
  from: "",
  to: "",
  accountId: "",
  group: "",
  line: "",
  kind: "all",
  needsReview: false,
  pending: false,
  excluded: false,
  hasReceipt: false,
};

type RawParams = Record<string, string | string[] | undefined> | URLSearchParams;

function first(params: RawParams, key: string): string {
  if (params instanceof URLSearchParams) return params.get(key) ?? "";
  const value = params[key];
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** True only for a real calendar day, not "2026-02-31". */
export function isIsoDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Reads the query string into filters. Anything unrecognized falls back to its default. */
export function parseFilters(params: RawParams): TransactionFilters {
  const range = first(params, "range");
  const kind = first(params, "kind");
  const from = first(params, "from");
  const to = first(params, "to");
  const customOk = isIsoDay(from) || isIsoDay(to);
  const parsedRange: RangePreset = (RANGE_PRESETS as readonly string[]).includes(range)
    ? (range as RangePreset)
    : DEFAULT_RANGE;
  return {
    q: first(params, "q").trim().slice(0, 80),
    // A "custom" range with no usable date would be an unbounded search; treat it as the default.
    range: parsedRange === "custom" && !customOk ? DEFAULT_RANGE : parsedRange,
    from: isIsoDay(from) ? from : "",
    to: isIsoDay(to) ? to : "",
    accountId: first(params, "account"),
    group: first(params, "group").slice(0, 80),
    // A line only means something inside its group.
    line: first(params, "group") ? first(params, "line").slice(0, 80) : "",
    kind: (KINDS as readonly string[]).includes(kind) ? (kind as KindFilter) : "all",
    needsReview: first(params, "review") === "1",
    pending: first(params, "pending") === "1",
    excluded: first(params, "excluded") === "1",
    hasReceipt: first(params, "receipt") === "1",
  };
}

/** The query string for these filters, with defaults left out. */
export function filtersToQuery(filters: TransactionFilters): string {
  const p = new URLSearchParams();
  if (filters.q) p.set("q", filters.q);
  if (filters.range !== DEFAULT_RANGE) p.set("range", filters.range);
  if (filters.range === "custom") {
    if (filters.from) p.set("from", filters.from);
    if (filters.to) p.set("to", filters.to);
  }
  if (filters.accountId) p.set("account", filters.accountId);
  if (filters.group) p.set("group", filters.group);
  if (filters.group && filters.line) p.set("line", filters.line);
  if (filters.kind !== "all") p.set("kind", filters.kind);
  if (filters.needsReview) p.set("review", "1");
  if (filters.pending) p.set("pending", "1");
  if (filters.excluded) p.set("excluded", "1");
  if (filters.hasReceipt) p.set("receipt", "1");
  return p.toString();
}

export interface ChicagoDay {
  year: number;
  month: number;
  day: number;
}

const utcDay = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

export interface DateWindow {
  /** Inclusive lower bound, or null for no lower bound. */
  start: Date | null;
  /** Exclusive upper bound, or null for no upper bound. */
  end: Date | null;
}

/** The [start, end) window a range preset means, given today's Chicago date. */
export function resolveDateWindow(filters: Pick<TransactionFilters, "range" | "from" | "to">, today: ChicagoDay): DateWindow {
  const { year: y, month: m, day: d } = today;
  switch (filters.range) {
    case "this-month":
      return { start: utcDay(y, m, 1), end: utcDay(y, m + 1, 1) };
    case "last-month":
      return { start: utcDay(y, m - 1, 1), end: utcDay(y, m, 1) };
    case "3-months":
      // The last 90 days including today.
      return { start: utcDay(y, m, d - 89), end: null };
    case "this-year":
      return { start: utcDay(y, 1, 1), end: utcDay(y + 1, 1, 1) };
    case "all":
      return { start: null, end: null };
    case "custom": {
      const start = isIsoDay(filters.from) ? utcDay(...(filters.from.split("-").map(Number) as [number, number, number])) : null;
      let end: Date | null = null;
      if (isIsoDay(filters.to)) {
        const [ty, tm, td] = filters.to.split("-").map(Number);
        end = utcDay(ty, tm, td + 1); // the "to" day is inclusive
      }
      return { start, end };
    }
  }
}

/** Parses "12.50", "$12.50" or "-12" into cents, or null when the text isn't an amount. */
export function parseAmountSearch(text: string): number | null {
  const match = /^[-+]?\$?(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

/** Number of active filters beyond the date range, for the badge on the Filters button. */
export function activeFilterCount(filters: TransactionFilters): number {
  return [
    filters.accountId,
    filters.group,
    filters.kind !== "all",
    filters.needsReview,
    filters.pending,
    filters.excluded,
    filters.hasReceipt,
  ].filter(Boolean).length;
}
