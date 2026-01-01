import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  DEFAULT_RANGE,
  EMPTY_FILTERS,
  filtersToQuery,
  isIsoDay,
  parseAmountSearch,
  parseFilters,
  resolveDateWindow,
} from "../filters";

const d = (y: number, m: number, day: number) => new Date(Date.UTC(y, m - 1, day));
const today = { year: 2026, month: 12, day: 4 };

describe("parseFilters", () => {
  it("defaults when the query is empty", () => {
    expect(parseFilters(new URLSearchParams(""))).toEqual(EMPTY_FILTERS);
    expect(EMPTY_FILTERS.range).toBe(DEFAULT_RANGE);
  });

  it("reads every filter", () => {
    const f = parseFilters(
      new URLSearchParams("q=chipotle&range=custom&from=2026-11-01&to=2026-11-30&account=a1&group=Food&line=Groceries&kind=spending&review=1&pending=1&excluded=1&receipt=1"),
    );
    expect(f).toEqual({
      q: "chipotle",
      range: "custom",
      from: "2026-11-01",
      to: "2026-11-30",
      accountId: "a1",
      group: "Food",
      line: "Groceries",
      kind: "spending",
      needsReview: true,
      pending: true,
      excluded: true,
      hasReceipt: true,
    });
  });

  it("accepts Next's plain-object searchParams, taking the first of a repeated key", () => {
    expect(parseFilters({ q: ["a", "b"], kind: "income" }).q).toBe("a");
    expect(parseFilters({ kind: "income" }).kind).toBe("income");
  });

  it("ignores unknown values instead of failing", () => {
    const f = parseFilters(new URLSearchParams("range=nope&kind=zzz&from=2026-02-31&review=yes"));
    expect(f.range).toBe(DEFAULT_RANGE);
    expect(f.kind).toBe("all");
    expect(f.from).toBe("");
    expect(f.needsReview).toBe(false);
  });

  it("does not let a custom range with no usable date become an unbounded search", () => {
    expect(parseFilters(new URLSearchParams("range=custom")).range).toBe(DEFAULT_RANGE);
    expect(parseFilters(new URLSearchParams("range=custom&to=2026-11-30")).range).toBe("custom");
  });

  it("drops a line that has no group", () => {
    expect(parseFilters(new URLSearchParams("line=Groceries")).line).toBe("");
  });

  it("trims and caps the search text", () => {
    expect(parseFilters(new URLSearchParams("q=%20%20hello%20")).q).toBe("hello");
    expect(parseFilters(new URLSearchParams(`q=${"x".repeat(200)}`)).q).toHaveLength(80);
  });
});

describe("filtersToQuery", () => {
  it("omits defaults", () => {
    expect(filtersToQuery(EMPTY_FILTERS)).toBe("");
  });

  it("round-trips", () => {
    const f = parseFilters(new URLSearchParams("q=chip&range=last-month&group=Food&line=Groceries&kind=spending&review=1"));
    expect(parseFilters(new URLSearchParams(filtersToQuery(f)))).toEqual(f);
  });

  it("keeps custom dates only for a custom range", () => {
    expect(filtersToQuery({ ...EMPTY_FILTERS, range: "this-month", from: "2026-01-01" })).toBe("range=this-month");
    expect(filtersToQuery({ ...EMPTY_FILTERS, range: "custom", from: "2026-01-01", to: "2026-01-31" })).toBe(
      "range=custom&from=2026-01-01&to=2026-01-31",
    );
  });
});

describe("isIsoDay", () => {
  it("accepts real days only", () => {
    expect(isIsoDay("2026-02-28")).toBe(true);
    expect(isIsoDay("2026-02-29")).toBe(false);
    expect(isIsoDay("2026-2-1")).toBe(false);
    expect(isIsoDay("")).toBe(false);
  });
});

describe("resolveDateWindow", () => {
  it("this month is the 1st to the 1st of next month", () => {
    expect(resolveDateWindow({ ...EMPTY_FILTERS, range: "this-month" }, today)).toEqual({ start: d(2026, 12, 1), end: d(2027, 1, 1) });
  });

  it("last month crosses the year boundary", () => {
    expect(resolveDateWindow({ ...EMPTY_FILTERS, range: "last-month" }, { year: 2026, month: 1, day: 10 })).toEqual({
      start: d(2025, 12, 1),
      end: d(2026, 1, 1),
    });
  });

  it("last 90 days includes today and has no upper bound", () => {
    expect(resolveDateWindow({ ...EMPTY_FILTERS, range: "3-months" }, today)).toEqual({ start: d(2026, 9, 6), end: null });
  });

  it("this year and all time", () => {
    expect(resolveDateWindow({ ...EMPTY_FILTERS, range: "this-year" }, today)).toEqual({ start: d(2026, 1, 1), end: d(2027, 1, 1) });
    expect(resolveDateWindow({ ...EMPTY_FILTERS, range: "all" }, today)).toEqual({ start: null, end: null });
  });

  it("custom is inclusive of the end day", () => {
    expect(resolveDateWindow({ ...EMPTY_FILTERS, range: "custom", from: "2026-11-01", to: "2026-11-30" }, today)).toEqual({
      start: d(2026, 11, 1),
      end: d(2026, 12, 1),
    });
    expect(resolveDateWindow({ ...EMPTY_FILTERS, range: "custom", from: "", to: "2026-11-30" }, today)).toEqual({
      start: null,
      end: d(2026, 12, 1),
    });
  });
});

describe("parseAmountSearch", () => {
  it("reads dollars into cents", () => {
    expect(parseAmountSearch("12.50")).toBe(1250);
    expect(parseAmountSearch("$12.5")).toBe(1250);
    expect(parseAmountSearch("-12")).toBe(1200);
    expect(parseAmountSearch("0")).toBe(0);
  });

  it("returns null for anything that is not an amount", () => {
    expect(parseAmountSearch("chipotle")).toBeNull();
    expect(parseAmountSearch("12.345")).toBeNull();
    expect(parseAmountSearch("")).toBeNull();
    expect(parseAmountSearch("7 eleven")).toBeNull();
  });
});

describe("activeFilterCount", () => {
  it("counts filters other than search and range", () => {
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...EMPTY_FILTERS, accountId: "a", kind: "income", needsReview: true, q: "x", range: "all" })).toBe(3);
  });
});
