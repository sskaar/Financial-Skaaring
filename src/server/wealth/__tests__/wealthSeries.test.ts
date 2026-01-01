import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as WealthModule from "../wealthSeries";
import type * as SnapshotsModule from "../snapshots";

let prisma: PrismaClient;
let wealth: typeof WealthModule;
let snaps: typeof SnapshotsModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  wealth = await import("../wealthSeries");
  snaps = await import("../snapshots");
});
afterAll(async () => {
  await prisma.$disconnect();
});

const NOW = new Date("2026-06-15T18:00:00Z"); // 1pm Chicago, same calendar day
let seq = 0;
const token = () => `${++seq}-${Math.random().toString(36).slice(2, 6)}`;

async function makeAccount(opts: { balance: number; plaidType: string | null; name?: string }) {
  const account = await prisma.account.create({
    data: {
      name: opts.name ?? `Wealth ${token()}`,
      currentBalanceCents: opts.balance,
      plaidType: opts.plaidType,
    },
  });
  const batch = await prisma.importBatch.create({
    data: { accountId: account.id, fileName: "w", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
  });
  return { account, batch };
}

async function txn(accountId: string, batchId: string, day: string, cents: number, categorizedBy: string | null = null) {
  const t = token();
  await prisma.transaction.create({
    data: {
      accountId,
      importBatchId: batchId,
      postedDate: new Date(`${day}T00:00:00Z`),
      rawDescription: `w ${t}`,
      normalizedDesc: `w ${t}`,
      amountCents: cents,
      status: "posted",
      fingerprint: `wealth-${t}`,
      categorizedBy,
    },
  });
}

describe("getWealth", () => {
  it("reconstructs a checking account's history back from its current balance", async () => {
    const { account, batch } = await makeAccount({ balance: 100000, plaidType: "depository" });
    await txn(account.id, batch.id, "2026-06-13", 50000); // paycheck
    await txn(account.id, batch.id, "2026-06-14", -1000);
    const w = await wealth.getWealth(NOW);
    const on = (d: string) => w.days.find((x) => x.day === d)?.byAccount[account.id];
    expect(on("2026-06-15")).toBe(100000);
    expect(on("2026-06-14")).toBe(100000);
    expect(on("2026-06-13")).toBe(101000);
    expect(on("2026-06-12")).toBe(51000);
  });

  it("counts a credit card as owed: negative worth, in the owed total", async () => {
    const { account } = await makeAccount({ balance: 4000, plaidType: "credit" });
    const w = await wealth.getWealth(NOW);
    const card = w.accounts.find((a) => a.id === account.id)!;
    expect(card.liability).toBe(true);
    expect(card.signedCents).toBe(-4000);
    expect(w.netCents).toBe(w.holdingCents - w.owedCents);
  });

  it("a transfer between two accounts leaves the total unchanged", async () => {
    const a = await makeAccount({ balance: 100000, plaidType: "depository" });
    const b = await makeAccount({ balance: 200000, plaidType: "depository" });
    await txn(a.account.id, a.batch.id, "2026-06-12", -50000, "transfer");
    await txn(b.account.id, b.batch.id, "2026-06-12", 50000, "transfer");
    const w = await wealth.getWealth(NOW);
    const sum = (d: string) => {
      const day = w.days.find((x) => x.day === d)!;
      return day.byAccount[a.account.id] + day.byAccount[b.account.id];
    };
    expect(sum("2026-06-11")).toBe(sum("2026-06-12"));
  });

  it("ignores placeholder estimates and never lists the estimates account", async () => {
    const real = await makeAccount({ balance: 70000, plaidType: "depository" });
    await txn(real.account.id, real.batch.id, "2026-06-14", -9999, "placeholder");
    const est = await makeAccount({ balance: 1, plaidType: null, name: "Estimates (not a real account)" });
    const w = await wealth.getWealth(NOW);
    expect(w.days.find((d) => d.day === "2026-06-13")!.byAccount[real.account.id]).toBe(70000);
    expect(w.accounts.some((a) => a.id === est.account.id)).toBe(false);
  });

  it("a recorded snapshot anchors history, correcting drift from missed transactions", async () => {
    const { account, batch } = await makeAccount({ balance: 100000, plaidType: "depository" });
    await txn(account.id, batch.id, "2026-06-14", -1000);
    await prisma.balanceSnapshot.create({ data: { accountId: account.id, day: "2026-06-13", balanceCents: 90000 } });
    const w = await wealth.getWealth(NOW);
    expect(w.days.find((d) => d.day === "2026-06-13")!.byAccount[account.id]).toBe(90000);
  });
});

describe("recordBalanceSnapshots", () => {
  it("stores signed balances once per day and updates rather than duplicating", async () => {
    const card = await makeAccount({ balance: 2500, plaidType: "credit" });
    await snaps.recordBalanceSnapshots(NOW);
    await prisma.account.update({ where: { id: card.account.id }, data: { currentBalanceCents: 3000 } });
    await snaps.recordBalanceSnapshots(NOW);
    const rows = await prisma.balanceSnapshot.findMany({ where: { accountId: card.account.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].balanceCents).toBe(-3000);
    expect(rows[0].day).toBe("2026-06-15");
  });
});
