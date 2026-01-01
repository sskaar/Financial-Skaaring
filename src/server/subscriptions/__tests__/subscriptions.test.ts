import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type * as SubsModule from "@/server/subscriptions/subscriptions";

let prisma: PrismaClient;
let subs: typeof SubsModule;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  subs = await import("@/server/subscriptions/subscriptions");
});

afterAll(async () => {
  await prisma.subscription.deleteMany({ where: { name: { startsWith: "ZZSUBTEST" } } });
  await prisma.$disconnect();
});

let seq = 0;
const uniqueName = () => `ZZSUBTEST ${(seq += 1)} ${Math.random().toString(36).slice(2, 7)}`;
const NOW = new Date("2026-11-21T18:00:00Z"); // Nov 21, 2026 in America/Chicago

function input(overrides: Record<string, unknown> = {}) {
  return {
    name: uniqueName(),
    amountCents: 8610,
    intervalMonths: 12,
    anchorDate: new Date(Date.UTC(2026, 7, 6)),
    ...overrides,
  };
}

async function find(name: string, now = NOW) {
  const { rows } = await subs.listSubscriptions(now);
  return rows.find((r) => r.name === name);
}

describe("recurring suggestions", () => {
  let yearSeq = 33000;
  const token = () => `ZZREC${(seq += 1)}${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

  async function seedCharges(desc: string, dates: Date[], opts: { categorizedBy?: string; excluded?: boolean; placeholder?: boolean } = {}) {
    yearSeq += 1;
    const account = await prisma.account.create({
      data: { name: opts.placeholder ? "Estimates (not a real account)" : `Rec ${desc}` },
    });
    const batch = await prisma.importBatch.create({
      data: { accountId: account.id, fileName: "t", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
    });
    for (const [i, postedDate] of dates.entries()) {
      await prisma.transaction.create({
        data: {
          accountId: account.id,
          importBatchId: batch.id,
          postedDate,
          rawDescription: desc,
          normalizedDesc: desc,
          amountCents: -1299,
          status: "posted",
          fingerprint: `${desc}-${i}-${yearSeq}`,
          categorizedBy: opts.categorizedBy ?? null,
          excludedFromBudget: opts.excluded ?? false,
        },
      });
    }
  }

  const monthly = [new Date(Date.UTC(2026, 8, 3)), new Date(Date.UTC(2026, 9, 3)), new Date(Date.UTC(2026, 10, 3))];
  const mine = async (t: string) => (await subs.listRecurringSuggestions(NOW)).filter((s) => s.pattern.includes(t));

  it("suggests a monthly charge found in posted history", async () => {
    const t = token();
    await seedCharges(`STREAM ${t}`, monthly);
    const found = await mine(t);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ amountCents: 1299, intervalMonths: 1, chargeCount: 3 });
  });

  it("leaves out transfers, deposits, placeholder estimates and charges kept out of the budget", async () => {
    const t = token();
    await seedCharges(`XFER ${t}`, monthly, { categorizedBy: "transfer" });
    await seedCharges(`DEP ${t}`, monthly, { categorizedBy: "deposit" });
    await seedCharges(`PLACE ${t}`, monthly, { categorizedBy: "placeholder" });
    await seedCharges(`EXCL ${t}`, monthly, { excluded: true });
    expect(await mine(t)).toEqual([]);
  });

  it("stops suggesting once tracked by statement text, or dismissed", async () => {
    const t = token();
    await seedCharges(`TRACKED ${t}`, monthly);
    await seedCharges(`DISMISSED ${t}`, monthly);
    expect(await mine(t)).toHaveLength(2);

    await subs.createSubscription(input({ name: `ZZSUBTEST ${t}`, amountCents: 1299, intervalMonths: 1, matchPattern: `TRACKED ${t}` }));
    await subs.dismissRecurring(`dismissed ${t}`);
    await subs.dismissRecurring(`dismissed ${t}`); // idempotent
    expect(await mine(t)).toEqual([]);
    await prisma.recurringDismissal.deleteMany({ where: { pattern: `DISMISSED ${t}` } });
    expect(await mine(t)).toHaveLength(1);
  });

  it("flags a price change on a tracked subscription's row", async () => {
    const t = token();
    await seedCharges(`PRICEY ${t}`, monthly);
    const name = `ZZSUBTEST ${t}`;
    await subs.createSubscription(
      input({ name, amountCents: 999, intervalMonths: 1, anchorDate: new Date(Date.UTC(2026, 10, 3)), matchPattern: `PRICEY ${t}` }),
    );
    const row = await find(name);
    expect(row?.signals.priceChange).toEqual({ newAmountCents: 1299 });
    expect(row?.signals.missingCharge).toBe(false);
  });
});

describe("parseSubscriptionForm", () => {
  const base = { name: "Filters", amount: "59.99", intervalMonths: "12", nextCharge: "2027-03-01", matchPattern: "", note: "" };

  it("reads dollars into cents and a date input into UTC midnight", () => {
    const r = subs.parseSubscriptionForm(base);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.amountCents).toBe(5999);
      expect(r.data.anchorDate).toEqual(new Date(Date.UTC(2027, 2, 1)));
      expect(r.data.matchPattern).toBeUndefined();
    }
  });

  it("uppercases and checks the statement text", () => {
    const r = subs.parseSubscriptionForm({ ...base, matchPattern: " acmewater " });
    expect(r.ok && r.data.matchPattern).toBe("ACMEWATER");
    expect(subs.parseSubscriptionForm({ ...base, matchPattern: "ab" }).ok).toBe(false);
  });

  it("rejects a bad amount, date, interval, or name", () => {
    expect(subs.parseSubscriptionForm({ ...base, amount: "abc" }).ok).toBe(false);
    expect(subs.parseSubscriptionForm({ ...base, amount: "0" }).ok).toBe(false);
    expect(subs.parseSubscriptionForm({ ...base, nextCharge: "2027-02-30" }).ok).toBe(false);
    expect(subs.parseSubscriptionForm({ ...base, nextCharge: "" }).ok).toBe(false);
    expect(subs.parseSubscriptionForm({ ...base, intervalMonths: "5" }).ok).toBe(false);
    expect(subs.parseSubscriptionForm({ ...base, name: "  " }).ok).toBe(false);
  });
});

describe("listSubscriptions", () => {
  it("derives the next renewal and the monthly and yearly cost", async () => {
    const data = input();
    expect((await subs.createSubscription(data)).ok).toBe(true);
    const row = await find(data.name);
    expect(row?.nextRenewal).toEqual(new Date(Date.UTC(2027, 7, 6)));
    expect(row?.monthlyCents).toBe(718);
    expect(row?.yearlyCents).toBe(8610);
  });

  it("totals only active subscriptions and lists paused ones last", async () => {
    const before = await subs.listSubscriptions(NOW);
    const a = input({ amountCents: 1200, intervalMonths: 1 });
    const b = input({ amountCents: 3600, intervalMonths: 12 });
    const ra = await subs.createSubscription(a);
    const rb = await subs.createSubscription(b);
    if (!ra.ok || !rb.ok) throw new Error("create failed");

    const withBoth = await subs.listSubscriptions(NOW);
    expect(withBoth.monthlyCents - before.monthlyCents).toBe(1200 + 300);
    expect(withBoth.yearlyCents - before.yearlyCents).toBe(14400 + 3600);

    await subs.setSubscriptionStatus(ra.id, "paused");
    const afterPause = await subs.listSubscriptions(NOW);
    expect(afterPause.monthlyCents - before.monthlyCents).toBe(300);
    const names = afterPause.rows.map((r) => r.name);
    const firstPaused = afterPause.rows.findIndex((r) => r.status === "paused");
    expect(afterPause.rows.slice(firstPaused).every((r) => r.status === "paused")).toBe(true);
    expect(names).toContain(a.name);
  });

  it("shows the last matching posted debit and ignores deposits and pending charges", async () => {
    const token = `ZZSUBMATCH${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const account = await prisma.account.create({ data: { name: `Sub Test ${token}` } });
    const batch = await prisma.importBatch.create({
      data: { accountId: account.id, fileName: "sub", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
    });
    const mk = (n: number, postedDate: Date, amountCents: number, status = "posted") =>
      prisma.transaction.create({
        data: {
          accountId: account.id,
          importBatchId: batch.id,
          postedDate,
          rawDescription: `${token} ORDER`,
          normalizedDesc: `${token} ORDER`,
          amountCents,
          status,
          fingerprint: `${token}-${n}`,
        },
      });
    await mk(1, new Date(Date.UTC(2026, 7, 6)), -8610);
    await mk(2, new Date(Date.UTC(2026, 8, 1)), 5000); // refund: a deposit
    await mk(3, new Date(Date.UTC(2026, 10, 20)), -9999, "pending");

    const data = input({ matchPattern: token });
    expect((await subs.createSubscription(data)).ok).toBe(true);
    const row = await find(data.name);
    expect(row?.lastCharge).toEqual({ postedDate: new Date(Date.UTC(2026, 7, 6)), amountCents: 8610 });
  });

  it("lists renewals due within the window, active only", async () => {
    const soon = input({ anchorDate: new Date(Date.UTC(2026, 11, 5)), intervalMonths: 1 });
    const later = input({ anchorDate: new Date(Date.UTC(2027, 5, 1)) });
    const pausedSoon = input({ anchorDate: new Date(Date.UTC(2026, 11, 6)), intervalMonths: 1 });
    await subs.createSubscription(soon);
    await subs.createSubscription(later);
    const p = await subs.createSubscription(pausedSoon);
    if (!p.ok) throw new Error("create failed");
    await subs.setSubscriptionStatus(p.id, "paused");

    const upcoming = (await subs.listUpcomingRenewals(30, NOW)).map((r) => r.name);
    expect(upcoming).toContain(soon.name);
    expect(upcoming).not.toContain(later.name);
    expect(upcoming).not.toContain(pausedSoon.name);
  });
});

describe("update and delete", () => {
  it("edits in place and removes on delete, and a double delete is harmless", async () => {
    const data = input();
    const created = await subs.createSubscription(data);
    if (!created.ok) throw new Error("create failed");

    const edited = await subs.updateSubscription(created.id, { ...data, amountCents: 9999 });
    expect(edited.ok).toBe(true);
    expect((await find(data.name))?.amountCents).toBe(9999);

    await subs.deleteSubscription(created.id);
    await subs.deleteSubscription(created.id);
    expect(await find(data.name)).toBeUndefined();
  });

  it("refuses to edit a subscription that is gone", async () => {
    const r = await subs.updateSubscription("missing-id", input());
    expect(r.ok).toBe(false);
  });
});
