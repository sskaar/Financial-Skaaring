import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as DetailModule from "@/server/transactions/detail";

let prisma: PrismaClient;
let detail: typeof DetailModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  detail = await import("@/server/transactions/detail");
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 0;
let yearSeq = 32000;
const token = () => `ZZDT${(seq += 1)}${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

async function makeTx(overrides: { amountCents?: number; desc?: string } = {}) {
  const t = token();
  const account = await prisma.account.create({ data: { name: `Detail ${t}` } });
  const batch = await prisma.importBatch.create({
    data: { accountId: account.id, fileName: "d", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
  });
  const desc = overrides.desc ?? `MERCH ${t}`;
  const transaction = await prisma.transaction.create({
    data: {
      accountId: account.id,
      importBatchId: batch.id,
      postedDate: new Date(Date.UTC(2026, 10, 14)),
      rawDescription: desc,
      normalizedDesc: desc,
      amountCents: overrides.amountCents ?? -5000,
      status: "posted",
      fingerprint: `${t}-fp`,
    },
  });
  return { transaction, desc, t };
}

async function makeLine(name: string) {
  yearSeq += 1;
  const month = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 1, status: "draft" } });
  const group = await prisma.budgetGroup.create({ data: { name: `G ${name}`, budgetMonthId: month.id } });
  return prisma.budgetLine.create({ data: { name, groupId: group.id } });
}

describe("getTransactionDetail", () => {
  it("returns the row plus what the sheet needs", async () => {
    const { transaction, desc } = await makeTx();
    const d = await detail.getTransactionDetail(transaction.id);
    expect(d).toMatchObject({
      id: transaction.id,
      title: desc,
      amountCents: -5000,
      canRecoup: true,
      canWatch: true,
      watchId: null,
      countsTowardValue: "",
      receiptId: null,
      lineItems: [],
    });
    expect(d?.countsTowardChoices.map((c) => c.value)).toEqual(["2026-10", "", "2026-12"]);
    expect(d?.watchPattern.length).toBeGreaterThan(0);
  });

  it("offers neither recoup nor an alert on a deposit, and no recoup on a receipt-split charge", async () => {
    const deposit = await makeTx({ amountCents: 90000 });
    const d = await detail.getTransactionDetail(deposit.transaction.id);
    expect(d).toMatchObject({ canRecoup: false, canWatch: false });

    const split = await makeTx();
    await prisma.receipt.create({
      data: {
        imagePath: "r.jpg",
        status: "reconciled",
        transactionId: split.transaction.id,
        lineItems: { create: [{ name: "Eggs", lineTotalCents: 5000 }] },
      },
    });
    const s = await detail.getTransactionDetail(split.transaction.id);
    expect(s?.canRecoup).toBe(false);
    expect(s?.lineItems).toEqual([{ id: expect.any(String), name: "Eggs", totalCents: 5000, categoryLabel: null }]);
    expect(s?.receiptStatus).toBe("reconciled");
  });

  it("is null for a missing id", async () => {
    expect(await detail.getTransactionDetail("nope")).toBeNull();
  });
});

describe("setTransactionNote", () => {
  it("saves, trims and clears", async () => {
    const { transaction } = await makeTx();
    const saved = await detail.setTransactionNote({ id: transaction.id, note: "  split with a friend " });
    expect(saved.ok && saved.detail.note).toBe("split with a friend");
    const cleared = await detail.setTransactionNote({ id: transaction.id, note: "   " });
    expect(cleared.ok && cleared.detail.note).toBe("");
    expect((await prisma.transaction.findUnique({ where: { id: transaction.id } }))?.note).toBeNull();
  });

  it("refuses a very long note and a missing transaction", async () => {
    const { transaction } = await makeTx();
    expect((await detail.setTransactionNote({ id: transaction.id, note: "x".repeat(501) })).ok).toBe(false);
    expect((await detail.setTransactionNote({ id: "nope", note: "hi" })).ok).toBe(false);
  });
});

describe("setTransactionExcluded", () => {
  it("excludes and puts it back, keeping the row either way", async () => {
    const { transaction } = await makeTx();
    const out = await detail.setTransactionExcluded({ id: transaction.id, excluded: true });
    expect(out.ok && out.detail.excluded).toBe(true);
    const back = await detail.setTransactionExcluded({ id: transaction.id, excluded: false });
    expect(back.ok && back.detail.excluded).toBe(false);
    expect(await prisma.transaction.findUnique({ where: { id: transaction.id } })).not.toBeNull();
  });

  it("reports a missing transaction", async () => {
    expect((await detail.setTransactionExcluded({ id: "nope", excluded: true })).ok).toBe(false);
  });
});

describe("changeTransactionCategory", () => {
  it("sets the category, marks it reviewed by the user, and learns a rule by default", async () => {
    const { transaction, desc } = await makeTx();
    const line = await makeLine(`Coffee ${token()}`);
    const result = await detail.changeTransactionCategory({ id: transaction.id, categoryKey: `budget_line:${line.id}`, makeRule: true });
    expect(result.ok).toBe(true);
    const row = await prisma.transaction.findUnique({ where: { id: transaction.id } });
    expect(row).toMatchObject({ budgetLineId: line.id, categorizedBy: "user", reviewed: true, confidence: 1 });
    expect(await prisma.categorizationRule.count({ where: { pattern: desc, budgetLineId: line.id } })).toBe(1);
  });

  it("creates no rule when opted out, and still categorizes", async () => {
    const { transaction, desc } = await makeTx();
    const line = await makeLine(`Target ${token()}`);
    const result = await detail.changeTransactionCategory({ id: transaction.id, categoryKey: `budget_line:${line.id}`, makeRule: false });
    expect(result.ok && result.detail.categoryLabel).toBe(line.name);
    expect(await prisma.categorizationRule.count({ where: { pattern: desc } })).toBe(0);
  });

  it("rejects a malformed key and a missing transaction", async () => {
    const { transaction } = await makeTx();
    expect((await detail.changeTransactionCategory({ id: transaction.id, categoryKey: "bogus", makeRule: true })).ok).toBe(false);
    expect((await detail.changeTransactionCategory({ id: "nope", categoryKey: "budget_line:x", makeRule: true })).ok).toBe(false);
  });
});
