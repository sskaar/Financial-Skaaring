import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { setRecoup as SetRecoupFn } from "@/server/budget/recoup";

/**
 * setRecoup's refusals matter as much as its happy path: each one stops a
 * recoup that would look saved but quietly do the wrong thing to spending.
 */

let prisma: PrismaClient;
let setRecoup: typeof SetRecoupFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ setRecoup } = await import("@/server/budget/recoup"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 0;
function token(): string {
  seq += 1;
  return `${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function makeTransaction(amountCents: number) {
  const account = await prisma.account.create({
    data: { name: `Recoup Test Account ${token()}` },
  });
  const batch = await prisma.importBatch.create({
    data: {
      accountId: account.id,
      fileName: "recoup-fixture",
      rowCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });
  const t = token();
  return prisma.transaction.create({
    data: {
      accountId: account.id,
      importBatchId: batch.id,
      postedDate: new Date("2026-08-01T00:00:00Z"),
      rawDescription: `RECOUP ${t}`,
      normalizedDesc: `RECOUP ${t}`,
      amountCents,
      status: "posted",
      fingerprint: `recoup-fp-${t}`,
    },
  });
}

async function recoupOf(id: string) {
  return (await prisma.transaction.findUniqueOrThrow({ where: { id } })).recoupCents;
}

describe("setRecoup", () => {
  it("saves a recoup smaller than the charge", async () => {
    const t = await makeTransaction(-51100);
    expect(await setRecoup({ transactionId: t.id, recoupCents: 30000 })).toEqual({ ok: true });
    expect(await recoupOf(t.id)).toBe(30000);
  });

  it("accepts a recoup equal to the charge", async () => {
    const t = await makeTransaction(-51100);
    expect(await setRecoup({ transactionId: t.id, recoupCents: 51100 })).toEqual({ ok: true });
    expect(await recoupOf(t.id)).toBe(51100);
  });

  it("zero clears a previously saved recoup", async () => {
    const t = await makeTransaction(-51100);
    await setRecoup({ transactionId: t.id, recoupCents: 30000 });
    expect(await setRecoup({ transactionId: t.id, recoupCents: 0 })).toEqual({ ok: true });
    expect(await recoupOf(t.id)).toBe(0);
  });

  it("refuses a recoup larger than the charge, and leaves the row unchanged", async () => {
    const t = await makeTransaction(-51100);
    const result = await setRecoup({ transactionId: t.id, recoupCents: 51101 });
    expect(result.ok).toBe(false);
    expect(await recoupOf(t.id)).toBe(0);
  });

  it("refuses a negative or fractional amount of cents", async () => {
    const t = await makeTransaction(-51100);
    expect((await setRecoup({ transactionId: t.id, recoupCents: -1 })).ok).toBe(false);
    expect((await setRecoup({ transactionId: t.id, recoupCents: 10.5 })).ok).toBe(false);
    expect(await recoupOf(t.id)).toBe(0);
  });

  it("refuses a recoup on a deposit", async () => {
    const t = await makeTransaction(50000);
    const result = await setRecoup({ transactionId: t.id, recoupCents: 100 });
    expect(result.ok).toBe(false);
    expect(await recoupOf(t.id)).toBe(0);
  });

  it("refuses a recoup on a charge already split by a reconciled receipt", async () => {
    const t = await makeTransaction(-51100);
    await prisma.receipt.create({
      data: { imagePath: `recoup-${token()}.jpg`, status: "reconciled", transactionId: t.id },
    });
    const result = await setRecoup({ transactionId: t.id, recoupCents: 100 });
    expect(result.ok).toBe(false);
    expect(await recoupOf(t.id)).toBe(0);
  });

  it("reports a missing transaction instead of throwing", async () => {
    const result = await setRecoup({ transactionId: "does-not-exist", recoupCents: 100 });
    expect(result.ok).toBe(false);
  });
});
