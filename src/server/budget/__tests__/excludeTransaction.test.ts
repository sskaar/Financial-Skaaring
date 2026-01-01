import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { excludeTransaction as ExcludeTransactionFn } from "@/server/budget/excludeTransaction";
import type { listPendingReview as ListPendingReviewFn } from "@/server/categorization/reviewQueue";

let prisma: PrismaClient;
let excludeTransaction: typeof ExcludeTransactionFn;
let listPendingReview: typeof ListPendingReviewFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ excludeTransaction } = await import("@/server/budget/excludeTransaction"));
  ({ listPendingReview } = await import("@/server/categorization/reviewQueue"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 0;
function token(): string {
  seq += 1;
  return `${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function makePendingReviewTransaction() {
  const account = await prisma.account.create({
    data: { name: `Exclude Test Account ${token()}` },
  });
  const batch = await prisma.importBatch.create({
    data: {
      accountId: account.id,
      fileName: "exclude-fixture",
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
      rawDescription: `WEDDING VENUE ${t}`,
      normalizedDesc: `WEDDING VENUE ${t}`,
      amountCents: -250000,
      status: "posted",
      fingerprint: `exclude-fp-${t}`,
      reviewed: false,
    },
  });
}

describe("excludeTransaction", () => {
  it("flags the transaction as excluded and removes it from the Review Queue, keeping the row", async () => {
    const t = await makePendingReviewTransaction();
    expect((await listPendingReview()).some((row) => row.id === t.id)).toBe(true);

    expect(await excludeTransaction({ transactionId: t.id })).toEqual({ ok: true });

    const after = await prisma.transaction.findUniqueOrThrow({ where: { id: t.id } });
    expect(after.excludedFromBudget).toBe(true);
    // The row must survive: deleting it would drop its dedup fingerprint (§7).
    expect(after.fingerprint).toBe(t.fingerprint);
    expect((await listPendingReview()).some((row) => row.id === t.id)).toBe(false);
  });

  it("reports a missing transaction instead of throwing", async () => {
    expect((await excludeTransaction({ transactionId: "does-not-exist" })).ok).toBe(false);
  });

  it("rejects a blank id", async () => {
    expect((await excludeTransaction({ transactionId: "   " })).ok).toBe(false);
  });
});
