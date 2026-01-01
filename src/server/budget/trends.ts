/**
 * Trends math (docs/DESIGN.md §10.14). Pure: no Prisma, no React, so the page, the chart (a
 * Client Component) and the tests all share it.
 *
 * Input is each BudgetMonth's lines with their §10.2 spend. Funds and the Savings Pool are
 * savings, not spending, and are removed by the loader before they reach here. A line is the
 * same line across months by group + line name.
 */

export interface YearMonth {
  year: number;
  month: number;
}

export interface TrendLine {
  group: string;
  line: string;
  plannedCents: number;
  spentCents: number;
}

export interface TrendMonth extends YearMonth {
  lines: TrendLine[];
}

export interface MonthPoint extends YearMonth {
  plannedCents: number;
  spentCents: number;
  /** The month is the current one and not over yet. */
  inProgress: boolean;
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function monthShortName(month: number): string {
  return MONTH_SHORT[month - 1] ?? "";
}

const index = (ym: YearMonth) => ym.year * 12 + (ym.month - 1);
const fromIndex = (i: number): YearMonth => ({ year: Math.floor(i / 12), month: (i % 12) + 1 });

export function addMonths(ym: YearMonth, delta: number): YearMonth {
  return fromIndex(index(ym) + delta);
}

/** The `count` calendar months ending at `end`, oldest first. */
export function monthWindow(end: YearMonth, count: number): YearMonth[] {
  return Array.from({ length: count }, (_, i) => addMonths(end, i - (count - 1)));
}

function matches(line: TrendLine, group: string | null, lineName: string | null): boolean {
  if (group !== null && line.group !== group) return false;
  if (lineName !== null && line.line !== lineName) return false;
  return true;
}

/**
 * Planned and spent for each month of the window. A month with no BudgetMonth, or with no
 * matching lines, is zero rather than skipped, so the axis is honest about gaps.
 * `group`/`line` narrow it to one group or one line; with neither it is all spending.
 */
export function monthSeries(
  months: readonly TrendMonth[],
  end: YearMonth,
  count: number,
  filter: { group?: string | null; line?: string | null } = {},
): MonthPoint[] {
  const byIndex = new Map(months.map((m) => [index(m), m]));
  const group = filter.group ?? null;
  const line = filter.line ?? null;
  return monthWindow(end, count).map((ym) => {
    const month = byIndex.get(index(ym));
    let plannedCents = 0;
    let spentCents = 0;
    for (const l of month?.lines ?? []) {
      if (!matches(l, group, line)) continue;
      plannedCents += l.plannedCents;
      spentCents += l.spentCents;
    }
    return { ...ym, plannedCents, spentCents, inProgress: index(ym) === index(end) };
  });
}

export interface GroupOption {
  name: string;
  lines: string[];
}

/** Groups and their lines as seen across `months`, groups by total spend (largest first). */
export function groupOptions(months: readonly TrendMonth[]): GroupOption[] {
  const spend = new Map<string, number>();
  const lines = new Map<string, Set<string>>();
  for (const m of months) {
    for (const l of m.lines) {
      spend.set(l.group, (spend.get(l.group) ?? 0) + l.spentCents);
      if (!lines.has(l.group)) lines.set(l.group, new Set());
      lines.get(l.group)!.add(l.line);
    }
  }
  return [...spend.keys()]
    .sort((a, b) => spend.get(b)! - spend.get(a)! || a.localeCompare(b))
    .map((name) => ({ name, lines: [...lines.get(name)!].sort((a, b) => a.localeCompare(b)) }));
}

export interface Mover {
  group: string;
  line: string;
  /** Spent in the latest complete month. */
  latestCents: number;
  /** Average spent over the months before it. */
  averageCents: number;
  changeCents: number;
  /** Percent change against the average; null when the average is zero. */
  changePercent: number | null;
}

export interface Movers {
  /** The latest complete month, or null when there is nothing to compare. */
  month: YearMonth | null;
  /** How many earlier months the average covers. */
  baselineMonths: number;
  up: Mover[];
  down: Mover[];
}

export const MOVER_BASELINE_MONTHS = 3;
/** Changes smaller than this are noise, not movement. */
export const MOVER_MIN_CHANGE_CENTS = 500;
export const MOVER_LIMIT = 5;

/**
 * The lines whose spending in the latest complete month (the one before `current`, which is
 * still in progress) moved most against their average over up to three months before it.
 * Only months that exist as budget months count toward the average; a line missing from one
 * of them spent zero there.
 */
export function findMovers(months: readonly TrendMonth[], current: YearMonth): Movers {
  const latestYm = addMonths(current, -1);
  const byIndex = new Map(months.map((m) => [index(m), m]));
  const latest = byIndex.get(index(latestYm));
  const baseline = [1, 2, 3]
    .slice(0, MOVER_BASELINE_MONTHS)
    .map((back) => byIndex.get(index(addMonths(latestYm, -back))))
    .filter((m): m is TrendMonth => m !== undefined);
  if (!latest || baseline.length === 0) return { month: null, baselineMonths: 0, up: [], down: [] };

  const key = (l: TrendLine) => `${l.group}\u0000${l.line}`;
  const names = new Map<string, { group: string; line: string }>();
  const sumLatest = new Map<string, number>();
  for (const l of latest.lines) {
    names.set(key(l), { group: l.group, line: l.line });
    sumLatest.set(key(l), (sumLatest.get(key(l)) ?? 0) + l.spentCents);
  }
  const sumBase = new Map<string, number>();
  for (const m of baseline) {
    for (const l of m.lines) {
      names.set(key(l), { group: l.group, line: l.line });
      sumBase.set(key(l), (sumBase.get(key(l)) ?? 0) + l.spentCents);
    }
  }

  const movers: Mover[] = [];
  for (const [k, name] of names) {
    const latestCents = sumLatest.get(k) ?? 0;
    const averageCents = Math.round((sumBase.get(k) ?? 0) / baseline.length);
    const changeCents = latestCents - averageCents;
    if (Math.abs(changeCents) < MOVER_MIN_CHANGE_CENTS) continue;
    movers.push({
      ...name,
      latestCents,
      averageCents,
      changeCents,
      changePercent: averageCents > 0 ? Math.round((changeCents / averageCents) * 100) : null,
    });
  }
  const order = (a: Mover, b: Mover) => a.group.localeCompare(b.group) || a.line.localeCompare(b.line);
  return {
    month: latestYm,
    baselineMonths: baseline.length,
    up: movers
      .filter((m) => m.changeCents > 0)
      .sort((a, b) => b.changeCents - a.changeCents || order(a, b))
      .slice(0, MOVER_LIMIT),
    down: movers
      .filter((m) => m.changeCents < 0)
      .sort((a, b) => a.changeCents - b.changeCents || order(a, b))
      .slice(0, MOVER_LIMIT),
  };
}
