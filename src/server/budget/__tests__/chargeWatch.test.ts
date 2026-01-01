import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as ChargeWatchModule from "@/server/budget/chargeWatch";

/**
 * "Alert if charged again": a watch flags a merchant, and any LATER posted debit
 * matching it raises an alert until dismissed. The edge cases below are the ones
 * that would either miss a real second charge or cry wolf about the flagged one.
 */

let prisma: PrismaClient;
let cw: typeof ChargeWatchModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  cw = await import("@/server/budget/chargeWatch");
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 0;
/** A merchant word no other test (or fixture) shares, so a `contains` match can't leak across tests. */
function uniqueMerchant(): string {
  seq += 1;
  return `ZZSUB${seq}${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
}

async function makeFixtures() {
  const account = await prisma.account.create({
    data: { name: `Watch Test Account ${uniqueMerchant()}` },
  });
  const batch = await prisma.importBatch.create({
    data: { accountId: account.id, fileName: "watch-fixture", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
  });
  return { account, batch };
}

const day = (n: number) => new Date(Date.UTC(2026, 10, n)); // November 2026

async function makeTx(
  f: Awaited<ReturnType<typeof makeFixtures>>,
  opts: {
    desc: string;
    postedDate: Date;
    amountCents?: number;
    status?: string;
    excludedFromBudget?: boolean;
  },
) {
  seq += 1;
  return prisma.transaction.create({
    data: {
      accountId: f.account.id,
      importBatchId: f.batch.id,
      postedDate: opts.postedDate,
      rawDescription: opts.desc,
      normalizedDesc: opts.desc,
      merchant: opts.desc,
      amountCents: opts.amountCents ?? -2140,
      status: opts.status ?? "posted",
      fingerprint: `watch-fp-${seq}-${Math.random().toString(36).slice(2, 8)}`,
      excludedFromBudget: opts.excludedFromBudget ?? false,
    },
  });
}

async function alertsFor(watchId: string) {
  return (await cw.listChargeAlerts()).find((a) => a.watchId === watchId);
}

describe("defaultWatchPattern", () => {
  it("is the first word of the merchant, so differing descriptors share one watch", () => {
    expect(cw.defaultWatchPattern({ merchant: "CURSOR AI POWER", normalizedDesc: "CURSOR AI POWER" })).toBe("CURSOR");
    expect(cw.defaultWatchPattern({ merchant: "CURSOR", normalizedDesc: "CURSOR" })).toBe("CURSOR");
  });

  it("falls back to the normalized description when there is no merchant", () => {
    expect(cw.defaultWatchPattern({ merchant: null, normalizedDesc: "NETFLIX.COM 8665" })).toBe("NETFLIX.COM");
  });

  it("keeps the whole merchant when the first word is too short to be distinctive", () => {
    expect(cw.defaultWatchPattern({ merchant: "GROCER", normalizedDesc: "GROCER" })).toBe("GROCER");
  });
});

describe("watchCharge", () => {
  it("creates a watch dated from the flagged charge, and is idempotent", async () => {
    const f = await makeFixtures();
    const m = uniqueMerchant();
    const tx = await makeTx(f, { desc: `${m} AI POWER`, postedDate: day(3) });

    const first = await cw.watchCharge({ transactionId: tx.id, pattern: m });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const row = await prisma.chargeWatch.findUniqueOrThrow({ where: { id: first.watchId } });
    expect(row.pattern).toBe(m);
    expect(row.sinceDate.getTime()).toBe(day(3).getTime());

    const again = await cw.watchCharge({ transactionId: tx.id, pattern: m });
    expect(again).toMatchObject({ ok: true, watchId: first.watchId });
    expect(await prisma.chargeWatch.count({ where: { pattern: m } })).toBe(1);
  });

  it("normalizes the pattern (case, spacing) before matching", async () => {
    const f = await makeFixtures();
    const m = uniqueMerchant();
    const tx = await makeTx(f, { desc: `${m} AI POWER`, postedDate: day(3) });

    const result = await cw.watchCharge({ transactionId: tx.id, pattern: `  ${m.toLowerCase()}   ai   power ` });
    expect(result).toMatchObject({ ok: true, pattern: `${m} AI POWER` });
  });

  it("refuses a deposit, a too-short pattern, and text that isn't in the description", async () => {
    const f = await makeFixtures();
    const m = uniqueMerchant();
    const charge = await makeTx(f, { desc: m, postedDate: day(3) });
    const deposit = await makeTx(f, { desc: `${m} REFUND`, postedDate: day(3), amountCents: 2140 });

    expect((await cw.watchCharge({ transactionId: deposit.id, pattern: m })).ok).toBe(false);
    expect((await cw.watchCharge({ transactionId: charge.id, pattern: "ZZ" })).ok).toBe(false);
    expect((await cw.watchCharge({ transactionId: charge.id, pattern: "SOMETHING ELSE" })).ok).toBe(false);
    expect((await cw.watchCharge({ transactionId: "missing", pattern: m })).ok).toBe(false);
    expect(await prisma.chargeWatch.count({ where: { pattern: m } })).toBe(0);
  });
});

describe("listChargeAlerts", () => {
  it("alerts on a later posted debit with the same merchant, even under a different descriptor", async () => {
    const f = await makeFixtures();
    const m = uniqueMerchant();
    const flagged = await makeTx(f, { desc: `${m} AI POWER`, postedDate: day(3) });
    const w = await cw.watchCharge({ transactionId: flagged.id, pattern: m });
    if (!w.ok) throw new Error("watch failed");
    expect(await alertsFor(w.watchId)).toBeUndefined();

    const again = await makeTx(f, { desc: m, postedDate: day(13) });

    const alert = await alertsFor(w.watchId);
    expect(alert?.charges.map((c) => c.id)).toEqual([again.id]);
    expect(alert?.label).toBe(m);
  });

  it("does not alert on the flagged charge itself, an older charge, a pending one, a deposit, or another merchant", async () => {
    const f = await makeFixtures();
    const m = uniqueMerchant();
    const flagged = await makeTx(f, { desc: m, postedDate: day(10) });
    const w = await cw.watchCharge({ transactionId: flagged.id, pattern: m });
    if (!w.ok) throw new Error("watch failed");

    await makeTx(f, { desc: m, postedDate: day(5) }); // older
    await makeTx(f, { desc: m, postedDate: day(10) }); // same day as the flagged one
    await makeTx(f, { desc: m, postedDate: day(14), status: "pending" }); // not posted yet
    await makeTx(f, { desc: m, postedDate: day(14), amountCents: 2140 }); // a refund, not a charge
    await makeTx(f, { desc: uniqueMerchant(), postedDate: day(14) }); // different merchant

    expect(await alertsFor(w.watchId)).toBeUndefined();
  });

  it("still alerts when the new charge was excluded from the budget (it still billed the household)", async () => {
    const f = await makeFixtures();
    const m = uniqueMerchant();
    const flagged = await makeTx(f, { desc: m, postedDate: day(3) });
    const w = await cw.watchCharge({ transactionId: flagged.id, pattern: m });
    if (!w.ok) throw new Error("watch failed");
    await makeTx(f, { desc: m, postedDate: day(13), excludedFromBudget: true });

    expect((await alertsFor(w.watchId))?.charges).toHaveLength(1);
  });
});

describe("acknowledgeChargeAlert", () => {
  it("dismisses what has been seen, keeps watching, and alerts again on a later charge", async () => {
    const f = await makeFixtures();
    const m = uniqueMerchant();
    const flagged = await makeTx(f, { desc: m, postedDate: day(3) });
    const w = await cw.watchCharge({ transactionId: flagged.id, pattern: m });
    if (!w.ok) throw new Error("watch failed");
    await makeTx(f, { desc: m, postedDate: day(10) });
    expect(await alertsFor(w.watchId)).toBeDefined();

    await cw.acknowledgeChargeAlert(w.watchId);
    expect(await alertsFor(w.watchId)).toBeUndefined();
    expect(await prisma.chargeWatch.count({ where: { id: w.watchId } })).toBe(1); // still watching

    const later = await makeTx(f, { desc: m, postedDate: day(20) });
    expect((await alertsFor(w.watchId))?.charges.map((c) => c.id)).toEqual([later.id]);
  });

  it("is a no-op for an unknown watch or one with nothing to dismiss", async () => {
    await expect(cw.acknowledgeChargeAlert("does-not-exist")).resolves.toBeUndefined();
    const f = await makeFixtures();
    const m = uniqueMerchant();
    const flagged = await makeTx(f, { desc: m, postedDate: day(3) });
    const w = await cw.watchCharge({ transactionId: flagged.id, pattern: m });
    if (!w.ok) throw new Error("watch failed");
    await cw.acknowledgeChargeAlert(w.watchId);
    const row = await prisma.chargeWatch.findUniqueOrThrow({ where: { id: w.watchId } });
    expect(row.acknowledgedThrough).toBeNull();
  });
});

describe("stopWatching and findCoveringWatch", () => {
  it("stopWatching removes the watch and its alerts; a second call is harmless", async () => {
    const f = await makeFixtures();
    const m = uniqueMerchant();
    const flagged = await makeTx(f, { desc: m, postedDate: day(3) });
    const w = await cw.watchCharge({ transactionId: flagged.id, pattern: m });
    if (!w.ok) throw new Error("watch failed");
    await makeTx(f, { desc: m, postedDate: day(13) });

    await cw.stopWatching(w.watchId);
    await expect(cw.stopWatching(w.watchId)).resolves.toBeUndefined();

    expect(await alertsFor(w.watchId)).toBeUndefined();
    expect(await prisma.chargeWatch.count({ where: { id: w.watchId } })).toBe(0);
  });

  it("findCoveringWatch finds the watch whose pattern is inside a description", () => {
    const watches = [{ pattern: "CURSOR" }, { pattern: "NETFLIX" }];
    expect(cw.findCoveringWatch(watches, "CURSOR AI POWER")).toEqual({ pattern: "CURSOR" });
    expect(cw.findCoveringWatch(watches, "WALMART")).toBeUndefined();
  });
});
