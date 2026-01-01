import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { listCandidateTransactionsForManualLink as ListCandidatesFn } from "@/server/categorization/reviewQueue";

/**
 * The manual-link picker for an unmatched receipt. It used to offer the 50 most
 * recent transactions whenever the receipt had no purchase date, so a receipt
 * from August could never be linked to its own charge. It now ranks every
 * unlinked charge by how likely it is to be the right one.
 */

let prisma: PrismaClient;
let listCandidates: typeof ListCandidatesFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ listCandidateTransactionsForManualLink: listCandidates } = await import("@/server/categorization/reviewQueue"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 0;
function token(): string {
  seq += 1;
  return `${seq}${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
}

/** A store name no other test shares, so a fuzzy merchant match can't leak between tests. */
const uniqueStore = () => `ZZSTORE${token()}`;
/** Large, oddly-specific totals so another test's rows never fall in this test's amount band. */
let totalSeq = 8_000_000;
const nextTotal = () => (totalSeq += 77_777);

async function makeFixtures() {
  const account = await prisma.account.create({
    data: { name: `Candidates Account ${token()}` },
  });
  const batch = await prisma.importBatch.create({
    data: { accountId: account.id, fileName: "candidates", rowCount: 0, insertedCount: 0, duplicateCount: 0, upgradedCount: 0 },
  });
  return { account, batch };
}

async function makeTx(
  f: Awaited<ReturnType<typeof makeFixtures>>,
  opts: { desc: string; amountCents: number; postedDate: Date },
) {
  return prisma.transaction.create({
    data: {
      accountId: f.account.id,
      importBatchId: f.batch.id,
      postedDate: opts.postedDate,
      rawDescription: opts.desc,
      normalizedDesc: opts.desc,
      merchant: opts.desc,
      amountCents: opts.amountCents,
      status: "posted",
      fingerprint: `cand-fp-${token()}`,
    },
  });
}

async function makeReceipt(opts: { merchant: string; totalCents: number; purchaseDate?: Date | null; transactionId?: string }) {
  return prisma.receipt.create({
    data: {
      imagePath: `cand-${token()}.jpg`,
      merchant: opts.merchant,
      totalCents: opts.totalCents,
      purchaseDate: opts.purchaseDate ?? null,
      status: opts.transactionId ? "reconciled" : "unmatched",
      transactionId: opts.transactionId ?? null,
    },
  });
}

const day = (month: number, d: number) => new Date(Date.UTC(2026, month - 1, d));

describe("listCandidateTransactionsForManualLink", () => {
  it("finds an old charge for a receipt with no purchase date (it used to see only the 50 newest transactions)", async () => {
    const f = await makeFixtures();
    const store = uniqueStore();
    const total = nextTotal();
    // The right charge is from August, with plenty of newer charges after it.
    const target = await makeTx(f, { desc: store, amountCents: -total, postedDate: day(8, 15) });
    for (let i = 0; i < 60; i++) {
      await makeTx(f, { desc: `RECENT ${token()}`, amountCents: -(100 + i), postedDate: day(11, 1 + (i % 27)) });
    }
    const receipt = await makeReceipt({ merchant: store, totalCents: total });

    const ids = (await listCandidates(receipt)).map((t) => t.id);

    expect(ids).toContain(target.id);
    expect(ids[0]).toBe(target.id);
  });

  it("ranks best (store + amount) above amount-only, above store-only, and labels each", async () => {
    const f = await makeFixtures();
    const store = uniqueStore();
    const total = nextTotal();
    const storeOnly = await makeTx(f, { desc: store, amountCents: -(Math.floor(total / 4)), postedDate: day(9, 1) });
    const amountOnly = await makeTx(f, { desc: `OTHERPLACE ${token()}`, amountCents: -total, postedDate: day(9, 2) });
    const best = await makeTx(f, { desc: store, amountCents: -total, postedDate: day(9, 3) });
    const receipt = await makeReceipt({ merchant: store, totalCents: total });

    const result = await listCandidates(receipt);
    const byId = new Map(result.map((t) => [t.id, t]));

    expect(byId.get(best.id)?.relevance).toBe("best");
    expect(byId.get(amountOnly.id)?.relevance).toBe("amount");
    expect(byId.get(storeOnly.id)?.relevance).toBe("store");
    const order = result.map((t) => t.id);
    expect(order.indexOf(best.id)).toBeLessThan(order.indexOf(amountOnly.id));
    expect(order.indexOf(amountOnly.id)).toBeLessThan(order.indexOf(storeOnly.id));
  });

  it("counts a charge up to the tip allowance (25% above the receipt total) as fitting the amount", async () => {
    const f = await makeFixtures();
    const store = uniqueStore();
    const total = nextTotal();
    const withTip = await makeTx(f, { desc: store, amountCents: -Math.floor(total * 1.2), postedDate: day(9, 5) });
    const tooHigh = await makeTx(f, { desc: store, amountCents: -Math.floor(total * 1.3), postedDate: day(9, 5) });
    const receipt = await makeReceipt({ merchant: store, totalCents: total });

    const byId = new Map((await listCandidates(receipt)).map((t) => [t.id, t]));

    expect(byId.get(withTip.id)?.relevance).toBe("best");
    expect(byId.get(tooHigh.id)?.relevance).toBe("store");
  });

  it("among equally relevant charges, the one nearest the purchase date comes first; with no date, the nearest amount", async () => {
    const f = await makeFixtures();
    const store = uniqueStore();
    const total = nextTotal();
    const far = await makeTx(f, { desc: store, amountCents: -total, postedDate: day(7, 1) });
    const near = await makeTx(f, { desc: store, amountCents: -total, postedDate: day(8, 14) });
    const dated = await makeReceipt({ merchant: store, totalCents: total, purchaseDate: day(8, 15) });
    const datedIds = (await listCandidates(dated)).map((t) => t.id);
    expect(datedIds.indexOf(near.id)).toBeLessThan(datedIds.indexOf(far.id));

    const store2 = uniqueStore();
    const total2 = nextTotal();
    const closerAmount = await makeTx(f, { desc: store2, amountCents: -Math.floor(total2 / 2), postedDate: day(9, 1) });
    const fartherAmount = await makeTx(f, { desc: store2, amountCents: -Math.floor(total2 / 10), postedDate: day(9, 1) });
    const undated = await makeReceipt({ merchant: store2, totalCents: total2 });
    const undatedIds = (await listCandidates(undated)).map((t) => t.id);
    expect(undatedIds.indexOf(closerAmount.id)).toBeLessThan(undatedIds.indexOf(fartherAmount.id));
  });

  it("never offers a deposit, or a charge already linked to a different receipt — but keeps the receipt's own", async () => {
    const f = await makeFixtures();
    const store = uniqueStore();
    const total = nextTotal();
    const deposit = await makeTx(f, { desc: store, amountCents: total, postedDate: day(9, 1) });
    const takenCharge = await makeTx(f, { desc: store, amountCents: -total, postedDate: day(9, 2) });
    await makeReceipt({ merchant: store, totalCents: total, transactionId: takenCharge.id });
    const ownCharge = await makeTx(f, { desc: store, amountCents: -total, postedDate: day(9, 3) });
    const receipt = await makeReceipt({ merchant: store, totalCents: total, transactionId: ownCharge.id });

    const ids = (await listCandidates(receipt)).map((t) => t.id);

    expect(ids).not.toContain(deposit.id);
    expect(ids).not.toContain(takenCharge.id);
    expect(ids).toContain(ownCharge.id);
  });

  it("returns the account name so the picker can say which account a charge is on", async () => {
    const f = await makeFixtures();
    const store = uniqueStore();
    const total = nextTotal();
    const tx = await makeTx(f, { desc: store, amountCents: -total, postedDate: day(9, 1) });
    const receipt = await makeReceipt({ merchant: store, totalCents: total });

    const found = (await listCandidates(receipt)).find((t) => t.id === tx.id);

    expect(found?.account.name).toBe(f.account.name);
  });
});
