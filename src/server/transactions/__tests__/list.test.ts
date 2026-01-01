import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as ListModule from "@/server/transactions/list";
import { EMPTY_FILTERS, type TransactionFilters } from "@/server/transactions/filters";

let prisma: PrismaClient;
let list: typeof ListModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  list = await import("@/server/transactions/list");
});

afterAll(async () => {
  await prisma.$disconnect();
});

const NOW = new Date("2026-12-04T18:00:00Z"); // Dec 4, 2026 in America/Chicago
const day = (m: number, d: number) => new Date(Date.UTC(2026, m - 1, d));

let seq = 0;
let yearSeq = 31000;
const token = () => `ZZTX${(seq += 1)}${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

/** Filters that only match this test's rows: its unique token, over all time. */
function only(t: string, extra: Partial<TransactionFilters> = {}): TransactionFilters {
  return { ...EMPTY_FILTERS, q: t, range: "all", ...extra };
}

async function makeAccount(name = `Ledger ${token()}`) {
  const account = await prisma.account.create({ data: { name } });
  const batch = await prisma.importBatch.create({
    data: { accountId: account.id, fileName: "t", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
  });
  return { account, batch };
}

type Fixture = Awaited<ReturnType<typeof makeAccount>>;

async function tx(
  f: Fixture,
  t: string,
  o: {
    postedDate: Date;
    amountCents?: number;
    status?: string;
    reviewed?: boolean;
    excluded?: boolean;
    categorizedBy?: string | null;
    budgetLineId?: string | null;
    note?: string;
    desc?: string;
  },
) {
  return prisma.transaction.create({
    data: {
      accountId: f.account.id,
      importBatchId: f.batch.id,
      postedDate: o.postedDate,
      rawDescription: `${o.desc ?? "PURCHASE"} ${t}`,
      normalizedDesc: `${o.desc ?? "PURCHASE"} ${t}`,
      amountCents: o.amountCents ?? -1000,
      status: o.status ?? "posted",
      fingerprint: `${t}-${(seq += 1)}`,
      reviewed: o.reviewed ?? true,
      excludedFromBudget: o.excluded ?? false,
      categorizedBy: o.categorizedBy ?? null,
      budgetLineId: o.budgetLineId ?? null,
      note: o.note ?? null,
    },
  });
}

async function makeLine(groupName: string, lineName: string) {
  yearSeq += 1;
  const month = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 1, status: "draft" } });
  const group = await prisma.budgetGroup.create({ data: { name: groupName, budgetMonthId: month.id } });
  return prisma.budgetLine.create({ data: { name: lineName, groupId: group.id } });
}

describe("listTransactions filters", () => {
  it("orders newest first and shapes rows", async () => {
    const t = token();
    const f = await makeAccount();
    await tx(f, t, { postedDate: day(11, 1), amountCents: -111 });
    await tx(f, t, { postedDate: day(11, 20), amountCents: -222 });
    const page = await list.listTransactions(only(t), { now: NOW });
    expect(page.rows.map((r) => r.amountCents)).toEqual([-222, -111]);
    expect(page.rows[0]).toMatchObject({ day: "2026-11-20", kind: "spending", accountName: f.account.name, status: "posted", excluded: false });
    expect(page.nextCursor).toBeNull();
  });

  it("searches description, note and amount", async () => {
    const t = token();
    const f = await makeAccount();
    await tx(f, t, { postedDate: day(11, 2), amountCents: -4321, desc: "CHIPOTLE" });
    await tx(f, t, { postedDate: day(11, 3), amountCents: -99, desc: "OTHER", note: `birthday ${t}` });

    const byDesc = await list.listTransactions({ ...EMPTY_FILTERS, range: "all", q: `chipotle ${t}` }, { now: NOW });
    expect(byDesc.rows.map((r) => r.amountCents)).toEqual([-4321]);

    const byAmount = await list.listTransactions({ ...EMPTY_FILTERS, range: "all", q: "43.21" }, { now: NOW });
    expect(byAmount.rows.some((r) => r.amountCents === -4321 && r.accountName === f.account.name)).toBe(true);

    const byNote = await list.listTransactions({ ...EMPTY_FILTERS, range: "all", q: `birthday ${t}` }, { now: NOW });
    expect(byNote.rows.map((r) => r.amountCents)).toEqual([-99]);
  });

  it("applies the date presets in Chicago days", async () => {
    const t = token();
    const f = await makeAccount();
    await tx(f, t, { postedDate: day(12, 1), amountCents: -1 });
    await tx(f, t, { postedDate: day(11, 30), amountCents: -2 });
    await tx(f, t, { postedDate: day(9, 1), amountCents: -3 });
    await tx(f, t, { postedDate: day(7, 1), amountCents: -4 });

    const at = (range: TransactionFilters["range"]) =>
      list.listTransactions(only(t, { range }), { now: NOW }).then((p) => p.rows.map((r) => r.amountCents).sort((x, y) => x - y));
    expect(await at("this-month")).toEqual([-1]);
    expect(await at("last-month")).toEqual([-2]);
    expect(await at("3-months")).toEqual([-2, -1]); // Sep 6 onward; Sep 1 is outside
    expect(await at("this-year")).toEqual([-4, -3, -2, -1]);
    const custom = await list.listTransactions(only(t, { range: "custom", from: "2026-09-01", to: "2026-11-30" }), { now: NOW });
    expect(custom.rows.map((r) => r.amountCents).sort((x, y) => x - y)).toEqual([-3, -2]);
  });

  it("filters by account, kind and flags", async () => {
    const t = token();
    const a = await makeAccount();
    const b = await makeAccount();
    await tx(a, t, { postedDate: day(11, 5), amountCents: -100 });
    await tx(b, t, { postedDate: day(11, 6), amountCents: -200, status: "pending" });
    await tx(a, t, { postedDate: day(11, 7), amountCents: 300000, categorizedBy: "deposit" });
    await tx(a, t, { postedDate: day(11, 8), amountCents: -50000, categorizedBy: "transfer" });
    await tx(a, t, { postedDate: day(11, 9), amountCents: -700, reviewed: false });
    await tx(a, t, { postedDate: day(11, 10), amountCents: -800, excluded: true });

    const amounts = async (extra: Partial<TransactionFilters>) =>
      (await list.listTransactions(only(t, extra), { now: NOW })).rows.map((r) => r.amountCents).sort((x, y) => x - y);

    expect(await amounts({ accountId: b.account.id })).toEqual([-200]);
    expect(await amounts({ kind: "income" })).toEqual([300000]);
    expect(await amounts({ kind: "transfer" })).toEqual([-50000]);
    expect(await amounts({ kind: "spending" })).toEqual([-800, -700, -200, -100]);
    expect(await amounts({ pending: true })).toEqual([-200]);
    expect(await amounts({ excluded: true })).toEqual([-800]);
    expect(await amounts({ needsReview: true })).toEqual([-700]); // excluded rows never need review
  });

  it("filters by group and line across every month's copy, and finds receipt-split charges by their items", async () => {
    const t = token();
    const groupName = `Group ${t}`;
    const groceries = await makeLine(groupName, `Groceries ${t}`);
    const fuel = await makeLine(groupName, `Fuel ${t}`);
    const otherGroup = await makeLine(`Other ${t}`, `Groceries ${t}`);
    const f = await makeAccount();
    await tx(f, t, { postedDate: day(11, 5), amountCents: -100, budgetLineId: groceries.id });
    await tx(f, t, { postedDate: day(11, 6), amountCents: -200, budgetLineId: fuel.id });
    await tx(f, t, { postedDate: day(11, 7), amountCents: -300, budgetLineId: otherGroup.id });
    const split = await tx(f, t, { postedDate: day(11, 8), amountCents: -400 });
    await prisma.receipt.create({
      data: {
        imagePath: "x.jpg",
        status: "reconciled",
        transactionId: split.id,
        lineItems: { create: [{ name: "Milk", lineTotalCents: 400, budgetLineId: groceries.id }] },
      },
    });

    const amounts = async (extra: Partial<TransactionFilters>) =>
      (await list.listTransactions(only(t, extra), { now: NOW })).rows.map((r) => r.amountCents).sort((x, y) => x - y);

    expect(await amounts({ group: groupName })).toEqual([-400, -200, -100]);
    expect(await amounts({ group: groupName, line: `Groceries ${t}` })).toEqual([-400, -100]);
    expect(await amounts({ group: `Other ${t}` })).toEqual([-300]);

    const rows = (await list.listTransactions(only(t, { group: groupName }), { now: NOW })).rows;
    const splitRow = rows.find((r) => r.amountCents === -400);
    expect(splitRow).toMatchObject({ splitItemCount: 1, categoryLabel: null, categoryGroup: null });
    expect(rows.find((r) => r.amountCents === -100)).toMatchObject({ categoryGroup: groupName, categoryLabel: `Groceries ${t}` });
  });

  it("filters to charges that have a receipt", async () => {
    const t = token();
    const f = await makeAccount();
    const withReceipt = await tx(f, t, { postedDate: day(11, 5), amountCents: -100 });
    await tx(f, t, { postedDate: day(11, 6), amountCents: -200 });
    await prisma.receipt.create({ data: { imagePath: "y.jpg", status: "extracted", transactionId: withReceipt.id } });
    const rows = (await list.listTransactions(only(t, { hasReceipt: true }), { now: NOW })).rows;
    expect(rows.map((r) => r.amountCents)).toEqual([-100]);
    expect(rows[0].receiptId).not.toBeNull();
  });

  it("never lists placeholder estimates", async () => {
    const t = token();
    const real = await makeAccount();
    const estimates = await makeAccount("Estimates (not a real account)");
    await tx(real, t, { postedDate: day(11, 5), amountCents: -100 });
    await tx(estimates, t, { postedDate: day(11, 5), amountCents: -23150 });
    await tx(real, t, { postedDate: day(11, 6), amountCents: -999, categorizedBy: "placeholder" });
    const rows = (await list.listTransactions(only(t), { now: NOW })).rows;
    expect(rows.map((r) => r.amountCents)).toEqual([-100]);
  });
});

describe("listTransactions paging", () => {
  it("pages with a keyset cursor and never repeats or skips, including several rows on one day", async () => {
    const t = token();
    const f = await makeAccount();
    for (let i = 0; i < 7; i++) {
      // Three rows share a day so the cursor has to break ties on id.
      await tx(f, t, { postedDate: day(11, 10 + Math.floor(i / 3)), amountCents: -(i + 1) });
    }
    const seen: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await list.listTransactions(only(t), { cursor, limit: 3, now: NOW });
      seen.push(...page.rows.map((r) => r.amountCents));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor && pages < 10);

    expect(pages).toBe(3);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    // Newest day first.
    expect(seen.slice(0, 1)).toEqual([-7]);
  });

  it("returns no cursor when the last page is exactly full", async () => {
    const t = token();
    const f = await makeAccount();
    await tx(f, t, { postedDate: day(11, 1) });
    await tx(f, t, { postedDate: day(11, 2) });
    const page = await list.listTransactions(only(t), { limit: 2, now: NOW });
    expect(page.rows).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
  });

  it("ignores a malformed cursor and starts from the top", async () => {
    const t = token();
    const f = await makeAccount();
    await tx(f, t, { postedDate: day(11, 1) });
    const page = await list.listTransactions(only(t), { cursor: "garbage", now: NOW });
    expect(page.rows).toHaveLength(1);
  });
});

describe("summarizeTransactions", () => {
  it("totals the whole filtered set, not one page", async () => {
    const t = token();
    const f = await makeAccount();
    for (let i = 0; i < 5; i++) await tx(f, t, { postedDate: day(11, 1 + i), amountCents: -1000 });
    await tx(f, t, { postedDate: day(11, 9), amountCents: 150000, categorizedBy: "deposit" });
    await tx(f, t, { postedDate: day(11, 10), amountCents: -77700, excluded: true });
    const s = await list.summarizeTransactions(only(t), NOW);
    expect(s).toEqual({ count: 7, spentCents: 5000, incomeCents: 150000 });
  });
});

describe("listFilterOptions and countNeedingReview", () => {
  it("offers real accounts only, and the review count matches the queue's filter", async () => {
    const options = await list.listFilterOptions();
    expect(options.accounts.some((a) => a.name === "Estimates (not a real account)")).toBe(false);
    expect(Array.isArray(options.groups)).toBe(true);

    const t = token();
    const f = await makeAccount();
    const before = await list.countNeedingReview();
    await tx(f, t, { postedDate: day(11, 1), reviewed: false });
    await tx(f, t, { postedDate: day(11, 2), reviewed: false, excluded: true });
    await tx(f, t, { postedDate: day(11, 3), reviewed: true });
    expect(await list.countNeedingReview()).toBe(before + 1);
  });
});
