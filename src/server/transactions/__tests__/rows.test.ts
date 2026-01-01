import { describe, expect, it } from "vitest";
import { dayHeading, groupByDay, rowSpendCents, summarize, transactionKind, type TransactionRow } from "../rows";

function row(overrides: Partial<TransactionRow> = {}): TransactionRow {
  return {
    id: "t",
    day: "2026-12-03",
    title: "Store",
    rawDescription: "STORE",
    amountCents: -1000,
    status: "posted",
    accountName: "Checking",
    kind: "spending",
    categoryGroup: "Food",
    categoryLabel: "Groceries",
    splitItemCount: null,
    reviewed: true,
    excluded: false,
    recoupCents: 0,
    countsTowardMonth: null,
    receiptId: null,
    note: "",
    ...overrides,
  };
}

describe("transactionKind", () => {
  it("reads deposits and transfers from provenance; everything else is spending", () => {
    expect(transactionKind("deposit")).toBe("income");
    expect(transactionKind("transfer")).toBe("transfer");
    expect(transactionKind("user")).toBe("spending");
    expect(transactionKind("rule")).toBe("spending");
    expect(transactionKind(null)).toBe("spending");
  });
});

describe("rowSpendCents", () => {
  it("charges minus recoup for spending", () => {
    expect(rowSpendCents(row({ amountCents: -51100, recoupCents: 30000 }))).toBe(21100);
  });

  it("a refund subtracts", () => {
    expect(rowSpendCents(row({ amountCents: 3500 }))).toBe(-3500);
  });

  it("is zero for excluded rows, deposits and transfers", () => {
    expect(rowSpendCents(row({ excluded: true }))).toBe(0);
    expect(rowSpendCents(row({ kind: "income", amountCents: 200000 }))).toBe(0);
    expect(rowSpendCents(row({ kind: "transfer", amountCents: -50000 }))).toBe(0);
  });
});

describe("summarize", () => {
  it("adds spending and income separately and ignores transfers and excluded charges", () => {
    const s = summarize([
      row({ amountCents: -1000 }),
      row({ amountCents: -2500, recoupCents: 500 }),
      row({ amountCents: 400 }), // refund
      row({ amountCents: -99900, excluded: true }),
      row({ kind: "income", amountCents: 250000 }),
      row({ kind: "transfer", amountCents: -100000 }),
    ]);
    expect(s).toEqual({ count: 6, spentCents: 1000 + 2000 - 400, incomeCents: 250000 });
  });

  it("is empty-safe", () => {
    expect(summarize([])).toEqual({ count: 0, spentCents: 0, incomeCents: 0 });
  });
});

describe("groupByDay", () => {
  it("groups consecutive days and totals each day's spending", () => {
    const groups = groupByDay([
      row({ id: "a", day: "2026-12-04", amountCents: -1000 }),
      row({ id: "b", day: "2026-12-04", amountCents: -500 }),
      row({ id: "c", day: "2026-12-03", amountCents: -200 }),
      row({ id: "d", day: "2026-12-03", kind: "income", amountCents: 9000 }),
    ]);
    expect(groups.map((g) => [g.day, g.rows.length, g.spentCents])).toEqual([
      ["2026-12-04", 2, 1500],
      ["2026-12-03", 2, 200],
    ]);
  });

  it("returns nothing for no rows", () => {
    expect(groupByDay([])).toEqual([]);
  });
});

describe("dayHeading", () => {
  it("names today and yesterday, then weekday and date", () => {
    expect(dayHeading("2026-12-04", "2026-12-04")).toBe("Today");
    expect(dayHeading("2026-12-03", "2026-12-04")).toBe("Yesterday");
    expect(dayHeading("2026-12-01", "2026-12-04")).toBe("Tue, Dec 1");
  });

  it("handles yesterday across a month boundary and adds the year for other years", () => {
    expect(dayHeading("2026-11-30", "2026-12-01")).toBe("Yesterday");
    expect(dayHeading("2025-12-24", "2026-12-04")).toBe("Wed, Dec 24, 2025");
  });
});
