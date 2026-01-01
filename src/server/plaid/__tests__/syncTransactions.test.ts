import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { PlaidAdapter, PlaidTransactionInfo } from "@/server/plaid/adapter";
import { normalizeplaidTransaction } from "@/server/plaid/normalizeTransaction";
import type { syncPlaidItem as SyncPlaidItemFn } from "@/server/plaid/syncTransactions";

/**
 * docs/DESIGN.md §7.6 — syncPlaidItem(), the Plaid-sourced sibling of
 * the other DB-backed tests. Uses the real, migrated,
 * disposable test database (the
 * behavior under test IS the interaction with the DB's unique constraints),
 * and a FAKE PlaidAdapter exclusively — this suite never calls the real
 * Plaid API (no credentials exist for the household yet).
 *
 * `prisma`/`syncPlaidItem` are imported dynamically inside beforeAll, after
 * `DATABASE_URL` is set, per this codebase's established pattern (see
 * src/server/ai/__tests__/usageStats.test.ts's file header) — src/server/db.ts
 * reads `process.env.DATABASE_URL` at module-evaluation time, so anything
 * that transitively imports it (syncTransactions.ts does, via
 * categorizeNewTransactions.ts and prisma itself) must not be imported
 * before that env var is set. normalizeplaidTransaction/adapter types don't
 * touch the DB, so they're safe as ordinary static imports.
 */

let prisma: PrismaClient;
let syncPlaidItem: typeof SyncPlaidItemFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ syncPlaidItem } = await import("@/server/plaid/syncTransactions"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ---- fixtures ---------------------------------------------------------

let seq = 90000;
function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

async function makePlaidItem(overrides: { syncCursor?: string | null; institutionName?: string | null } = {}) {
  seq += 1;
  return prisma.plaidItem.create({
    data: {
      plaidItemId: `plaid-item-${seq}-${randomToken()}`,
      accessToken: `access-token-${seq}`,
      institutionName: overrides.institutionName ?? "Example Bank",
      syncCursor: overrides.syncCursor ?? null,
    },
  });
}

async function makeAccount(plaidItemId: string) {
  seq += 1;
  const plaidAccountId = `plaid-acc-${seq}-${randomToken()}`;
  const account = await prisma.account.create({
    data: {
      name: `Plaid Test Account ${seq}`,
      plaidItemId,
      plaidAccountId,
    },
  });
  return { account, plaidAccountId };
}

function makeTxn(overrides: Partial<PlaidTransactionInfo> = {}): PlaidTransactionInfo {
  seq += 1;
  return {
    plaidTransactionId: `plaid-txn-${seq}-${randomToken()}`,
    plaidAccountId: "plaid-acc-placeholder",
    amountCents: -1250,
    isoDate: "2026-08-01",
    name: `MERCHANT ${seq}`,
    merchantName: null,
    pending: false,
    ...overrides,
  };
}

/** All five PlaidAdapter methods stubbed to throw by default — syncPlaidItem
 * only ever calls syncTransactions/getBalances, so a test accidentally
 * exercising createLinkToken/exchangePublicToken/getAccounts is a bug in the
 * function under test, not something to silently allow. */
function makeFakeAdapter(overrides: Partial<PlaidAdapter>): PlaidAdapter {
  return {
    createLinkToken: async () => {
      throw new Error("createLinkToken should not be called by syncPlaidItem");
    },
    exchangePublicToken: async () => {
      throw new Error("exchangePublicToken should not be called by syncPlaidItem");
    },
    getAccounts: async () => {
      throw new Error("getAccounts should not be called by syncPlaidItem");
    },
    getBalances: async () => [],
    syncTransactions: async () => ({
      added: [],
      modified: [],
      removed: [],
      nextCursor: "cursor-empty",
      hasMore: false,
    }),
    ...overrides,
  };
}

/** One-shot (non-paginated) syncTransactions fake — the common case. */
function oneShotSync(
  page: { added?: PlaidTransactionInfo[]; modified?: PlaidTransactionInfo[]; removed?: { plaidTransactionId: string }[] },
  nextCursor: string,
): PlaidAdapter["syncTransactions"] {
  return async () => ({
    added: page.added ?? [],
    modified: page.modified ?? [],
    removed: page.removed ?? [],
    nextCursor,
    hasMore: false,
  });
}

describe("syncPlaidItem (§7.6)", () => {
  it("throws a clear error for an unknown plaidItemId", async () => {
    await expect(syncPlaidItem("nonexistent-id", makeFakeAdapter({}))).rejects.toThrow(/unknown/i);
  });

  it("first sync inserts new transactions (debit negative, credit positive preserved), creates an ImportBatch, updates balances and the cursor", async () => {
    const plaidItem = await makePlaidItem({ institutionName: "Example Bank" });
    const { account, plaidAccountId } = await makeAccount(plaidItem.id);

    const debitTxn = makeTxn({ plaidAccountId, amountCents: -4599, name: "TARGET", pending: false });
    const creditTxn = makeTxn({ plaidAccountId, amountCents: 200000, name: "PAYROLL DEPOSIT", pending: false });

    const adapter = makeFakeAdapter({
      syncTransactions: oneShotSync({ added: [debitTxn, creditTxn] }, "cursor-1"),
      getBalances: async () => [{ plaidAccountId, currentCents: 123456, availableCents: 120000 }],
    });

    const result = await syncPlaidItem(plaidItem.id, adapter);

    expect(result.inserted).toBe(2);
    expect(result.duplicates).toBe(0);
    expect(result.modified).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.insertedTransactionIds).toHaveLength(2);

    const rows = await prisma.transaction.findMany({
      where: { id: { in: result.insertedTransactionIds } },
      orderBy: { amountCents: "asc" },
    });
    expect(rows).toHaveLength(2);
    // Sign convention: already-flipped-by-adapter amounts pass through
    // unchanged — a debit stays negative, a credit stays positive.
    expect(rows[0].amountCents).toBe(-4599);
    expect(rows[0].plaidTransactionId).toBe(debitTxn.plaidTransactionId);
    expect(rows[1].amountCents).toBe(200000);
    expect(rows[1].plaidTransactionId).toBe(creditTxn.plaidTransactionId);
    // Uncategorized (no rules/categories configured in this isolated test
    // data) — categorizeNewTransactions ran but had nothing to match against,
    // the same way the other DB-backed tests do.
    // The debit is spending: uncategorized, so it waits for review. The credit
    // is a deposit (not spending), so it skips review and is recorded as one.
    expect(rows[0].budgetLineId).toBeNull();
    expect(rows[0].reviewed).toBe(false);
    expect(rows[1].budgetLineId).toBeNull();
    expect(rows[1].reviewed).toBe(true);
    expect(rows[1].categorizedBy).toBe("deposit");

    // ImportBatch bookkeeping (§7.6 "ImportBatch reuse").
    expect(result.importBatchId).toBeTruthy();
    const batch = await prisma.importBatch.findUniqueOrThrow({ where: { id: result.importBatchId } });
    expect(batch.accountId).toBe(account.id);
    expect(batch.fileName).toContain("Example Bank");
    expect(batch.rowCount).toBe(2);
    expect(batch.insertedCount).toBe(2);
    expect(batch.duplicateCount).toBe(0);

    // Balance refresh.
    const refreshedAccount = await prisma.account.findUniqueOrThrow({ where: { id: account.id } });
    expect(refreshedAccount.currentBalanceCents).toBe(123456);
    expect(refreshedAccount.balanceUpdatedAt).toBeInstanceOf(Date);

    // Cursor persistence.
    const refreshedItem = await prisma.plaidItem.findUniqueOrThrow({ where: { id: plaidItem.id } });
    expect(refreshedItem.syncCursor).toBe("cursor-1");
    expect(refreshedItem.lastSyncedAt).toBeInstanceOf(Date);
  });

  it("re-syncing with the same added transaction inserts 0 new rows (plaidTransactionId dedup)", async () => {
    const plaidItem = await makePlaidItem({ syncCursor: "cursor-start" });
    const { plaidAccountId } = await makeAccount(plaidItem.id);
    const txn = makeTxn({ plaidAccountId });

    const firstResult = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({ syncTransactions: oneShotSync({ added: [txn] }, "cursor-a") }),
    );
    expect(firstResult.inserted).toBe(1);

    // Simulates Plaid's documented occasional redelivery of an already-seen
    // transaction on a later cursor page.
    const secondResult = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({ syncTransactions: oneShotSync({ added: [txn] }, "cursor-b") }),
    );
    expect(secondResult.inserted).toBe(0);
    expect(secondResult.duplicates).toBe(1);

    const count = await prisma.transaction.count({ where: { plaidTransactionId: txn.plaidTransactionId } });
    expect(count).toBe(1);
  });

  it("a transaction already stored with a fingerprint-colliding row is skipped as a duplicate, not double-inserted", async () => {
    const plaidItem = await makePlaidItem();
    const { account, plaidAccountId } = await makeAccount(plaidItem.id);
    const txn = makeTxn({ plaidAccountId, amountCents: -899, isoDate: "2026-08-05", name: "COFFEE SHOP" });

    // Simulate a pre-existing row from another source for the exact same real-world
    // transaction: same (accountId, fingerprint), but no plaidTransactionId,
    // exactly like a row stored before the account was linked.
    const normalized = normalizeplaidTransaction(txn, account.id);
    const priorBatch = await prisma.importBatch.create({
      data: {
        accountId: account.id,
        fileName: "manual-export",
        rowCount: 1,
        insertedCount: 1,
        duplicateCount: 0,
        upgradedCount: 0,
      },
    });
    const priorRow = await prisma.transaction.create({
      data: {
        accountId: account.id,
        importBatchId: priorBatch.id,
        postedDate: normalized.postedDate,
        rawDescription: normalized.rawDescription,
        normalizedDesc: normalized.normalizedDesc,
        merchant: normalized.merchant,
        amountCents: normalized.amountCents,
        status: normalized.status,
        fingerprint: normalized.fingerprint,
      },
    });

    const result = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({ syncTransactions: oneShotSync({ added: [txn] }, "cursor-fp") }),
    );

    expect(result.inserted).toBe(0);
    expect(result.duplicates).toBe(1);

    const rowsForAccount = await prisma.transaction.findMany({ where: { accountId: account.id } });
    expect(rowsForAccount).toHaveLength(1);
    expect(rowsForAccount[0].id).toBe(priorRow.id);
    expect(rowsForAccount[0].plaidTransactionId).toBeNull(); // untouched — still the original row.
  });

  it("a modified transaction updates in place and preserves a pre-existing categorization", async () => {
    const plaidItem = await makePlaidItem();
    const { plaidAccountId } = await makeAccount(plaidItem.id);
    const txn = makeTxn({ plaidAccountId, amountCents: -1000, pending: true });

    const insertResult = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({ syncTransactions: oneShotSync({ added: [txn] }, "cursor-1") }),
    );
    const transactionId = insertResult.insertedTransactionIds[0];

    // Simulate a prior user categorization (or rule/AI categorization) on
    // this row, which a Plaid amount-correction must NOT clobber.
    const budgetLine = await (async () => {
      seq += 1;
      const budgetMonth = await prisma.budgetMonth.create({ data: { year: seq, month: 1, status: "draft" } });
      const group = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Test Group" } });
      return prisma.budgetLine.create({ data: { groupId: group.id, name: "Test Line" } });
    })();
    await prisma.transaction.update({
      where: { id: transactionId },
      data: {
        budgetLineId: budgetLine.id,
        confidence: 1.0,
        categorizedBy: "user",
        reviewed: true,
      },
    });

    // Plaid reports the pending amount was corrected and the transaction posted.
    const modifiedTxn: PlaidTransactionInfo = {
      ...txn,
      amountCents: -1099,
      pending: false,
    };
    const modifyResult = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({ syncTransactions: oneShotSync({ modified: [modifiedTxn] }, "cursor-2") }),
    );

    expect(modifyResult.modified).toBe(1);
    expect(modifyResult.inserted).toBe(0);

    const updated = await prisma.transaction.findUniqueOrThrow({ where: { id: transactionId } });
    expect(updated.amountCents).toBe(-1099);
    expect(updated.status).toBe("posted");
    // Preserved, not overwritten:
    expect(updated.budgetLineId).toBe(budgetLine.id);
    expect(updated.confidence).toBe(1.0);
    expect(updated.categorizedBy).toBe("user");
    expect(updated.reviewed).toBe(true);
  });

  it("a modified transaction never seen before falls back to insert (two-layer dedup still applies)", async () => {
    const plaidItem = await makePlaidItem();
    const { plaidAccountId } = await makeAccount(plaidItem.id);
    const txn = makeTxn({ plaidAccountId });

    const result = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({ syncTransactions: oneShotSync({ modified: [txn] }, "cursor-1") }),
    );

    expect(result.modified).toBe(0);
    expect(result.inserted).toBe(1);
    expect(result.insertedTransactionIds).toHaveLength(1);
  });

  it("a removed transaction with no reconciled receipt is deleted", async () => {
    const plaidItem = await makePlaidItem();
    const { plaidAccountId } = await makeAccount(plaidItem.id);
    const txn = makeTxn({ plaidAccountId });

    const insertResult = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({ syncTransactions: oneShotSync({ added: [txn] }, "cursor-1") }),
    );
    const transactionId = insertResult.insertedTransactionIds[0];

    const removeResult = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({
        syncTransactions: oneShotSync({ removed: [{ plaidTransactionId: txn.plaidTransactionId }] }, "cursor-2"),
      }),
    );

    expect(removeResult.removed).toBe(1);
    const found = await prisma.transaction.findUnique({ where: { id: transactionId } });
    expect(found).toBeNull();
  });

  it("a removed transaction WITH a reconciled receipt is kept, not deleted (never destroy reconciliation work)", async () => {
    const plaidItem = await makePlaidItem();
    const { plaidAccountId } = await makeAccount(plaidItem.id);
    const txn = makeTxn({ plaidAccountId });

    const insertResult = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({ syncTransactions: oneShotSync({ added: [txn] }, "cursor-1") }),
    );
    const transactionId = insertResult.insertedTransactionIds[0];

    await prisma.receipt.create({
      data: {
        imagePath: "receipts/fake-receipt.png",
        status: "reconciled",
        transactionId,
      },
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const removeResult = await syncPlaidItem(
        plaidItem.id,
        makeFakeAdapter({
          syncTransactions: oneShotSync({ removed: [{ plaidTransactionId: txn.plaidTransactionId }] }, "cursor-2"),
        }),
      );

      expect(removeResult.removed).toBe(0);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }

    const found = await prisma.transaction.findUniqueOrThrow({ where: { id: transactionId } });
    expect(found.id).toBe(transactionId);
  });

  it("a removed transaction with no matching local row is a no-op (does not throw)", async () => {
    const plaidItem = await makePlaidItem();
    await makeAccount(plaidItem.id);

    const result = await syncPlaidItem(
      plaidItem.id,
      makeFakeAdapter({
        syncTransactions: oneShotSync({ removed: [{ plaidTransactionId: "never-existed" }] }, "cursor-1"),
      }),
    );
    expect(result.removed).toBe(0);
  });

  it("paginates through multiple pages until hasMore is false, accumulating results and persisting the final cursor", async () => {
    const plaidItem = await makePlaidItem();
    const { plaidAccountId } = await makeAccount(plaidItem.id);
    const txn1 = makeTxn({ plaidAccountId });
    const txn2 = makeTxn({ plaidAccountId });

    let call = 0;
    const syncTransactions: PlaidAdapter["syncTransactions"] = async (_accessToken, cursor) => {
      call += 1;
      if (call === 1) {
        expect(cursor).toBeNull(); // first call uses the PlaidItem's stored cursor (null — first-ever sync)
        return { added: [txn1], modified: [], removed: [], nextCursor: "page-1-cursor", hasMore: true };
      }
      expect(cursor).toBe("page-1-cursor");
      return { added: [txn2], modified: [], removed: [], nextCursor: "page-2-cursor", hasMore: false };
    };

    const result = await syncPlaidItem(plaidItem.id, makeFakeAdapter({ syncTransactions }));

    expect(call).toBe(2);
    expect(result.inserted).toBe(2);
    const refreshedItem = await prisma.plaidItem.findUniqueOrThrow({ where: { id: plaidItem.id } });
    expect(refreshedItem.syncCursor).toBe("page-2-cursor");
  });

  // ---- adversarial-review regressions -------------------------------------
  //
  // A Plaid transaction never has a balanceCents (§7.6), so its fingerprint
  // is always "weak"/provisional — the same category as a pending row
  // (§7.3). These tests cover the data-integrity bugs that weakness can
  // cause if the sync job's dedup treats "(accountId, fingerprint) already
  // exists" as a plain existence check instead of a count-aware one, or
  // processes `added` before `removed` — mirroring
  // the dedup suite's own
  // "pending-fingerprint-collision regressions" describe block.
  describe("weak-fingerprint dedup regressions", () => {
    it("a pending transaction reported as removed + re-added under a new id in the same page is not lost (Plaid's documented pending->posted-via-new-id behavior)", async () => {
      const plaidItem = await makePlaidItem();
      const { account, plaidAccountId } = await makeAccount(plaidItem.id);
      const pendingTxn = makeTxn({
        plaidAccountId,
        amountCents: -500,
        isoDate: "2026-08-01",
        name: "COFFEE SHOP",
        pending: true,
      });

      const insertResult = await syncPlaidItem(
        plaidItem.id,
        makeFakeAdapter({ syncTransactions: oneShotSync({ added: [pendingTxn] }, "cursor-1") }),
      );
      expect(insertResult.inserted).toBe(1);

      // Same page reports the old pending id removed AND a brand-new posted
      // id added, with identical date/amount/merchant — some institutions
      // represent a pending->posted transition this way instead of a single
      // `modified` entry.
      const postedTxn = makeTxn({
        plaidAccountId,
        amountCents: -500,
        isoDate: "2026-08-01",
        name: "COFFEE SHOP",
        pending: false,
      });
      const result = await syncPlaidItem(
        plaidItem.id,
        makeFakeAdapter({
          syncTransactions: oneShotSync(
            { removed: [{ plaidTransactionId: pendingTxn.plaidTransactionId }], added: [postedTxn] },
            "cursor-2",
          ),
        }),
      );

      expect(result.removed).toBe(1);
      expect(result.inserted).toBe(1);
      expect(result.duplicates).toBe(0);

      // Exactly one row survives — the new posted one — not zero (which is
      // what a same-fingerprint false-dedup against the about-to-be-removed
      // pending row would have produced).
      const rows = await prisma.transaction.findMany({ where: { accountId: account.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0].plaidTransactionId).toBe(postedTxn.plaidTransactionId);
      expect(rows[0].status).toBe("posted");
    });

    it("keeps two genuinely distinct same-day identical-looking Plaid transactions as two rows (no data loss from weak fingerprints)", async () => {
      const plaidItem = await makePlaidItem();
      const { account, plaidAccountId } = await makeAccount(plaidItem.id);
      const txnA = makeTxn({ plaidAccountId, amountCents: -1200, isoDate: "2026-08-02", name: "FAST FOOD" });
      const txnB = makeTxn({ plaidAccountId, amountCents: -1200, isoDate: "2026-08-02", name: "FAST FOOD" });

      const result = await syncPlaidItem(
        plaidItem.id,
        makeFakeAdapter({ syncTransactions: oneShotSync({ added: [txnA, txnB] }, "cursor-1") }),
      );

      // Both are genuinely distinct real purchases — neither may be silently
      // discarded as a "duplicate" of the other.
      expect(result.inserted).toBe(2);
      expect(result.duplicates).toBe(0);

      const rows = await prisma.transaction.findMany({ where: { accountId: account.id } });
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.fingerprint)).size).toBe(2);

      // A later poll redelivering both by plaidTransactionId must be a full
      // no-op (layer 1 of the two-layer dedup).
      const second = await syncPlaidItem(
        plaidItem.id,
        makeFakeAdapter({ syncTransactions: oneShotSync({ added: [txnA, txnB] }, "cursor-2") }),
      );
      expect(second.inserted).toBe(0);
      expect(second.duplicates).toBe(2);
      const countAfter = await prisma.transaction.count({ where: { accountId: account.id } });
      expect(countAfter).toBe(2);
    });

    it("a modified transaction whose corrected fingerprint collides with a different existing transaction updates safely instead of throwing", async () => {
      const plaidItem = await makePlaidItem();
      const { account, plaidAccountId } = await makeAccount(plaidItem.id);

      const txnA = makeTxn({ plaidAccountId, amountCents: -700, isoDate: "2026-08-03", name: "GROCERY STORE" });
      const txnB = makeTxn({
        plaidAccountId,
        amountCents: -900,
        isoDate: "2026-08-04",
        name: "GROCERY STORE",
        pending: true,
      });

      await syncPlaidItem(
        plaidItem.id,
        makeFakeAdapter({ syncTransactions: oneShotSync({ added: [txnA, txnB] }, "cursor-1") }),
      );

      // Plaid corrects B's pending amount/date to exactly match A's
      // already-posted identity (same account+date+amount+normalizedDesc —
      // Plaid rows never have a balanceCents to disambiguate, so this is a
      // real fingerprint collision, not just a hypothetical one).
      const correctedB: PlaidTransactionInfo = {
        ...txnB,
        amountCents: -700,
        isoDate: "2026-08-03",
        pending: false,
      };

      const result = await syncPlaidItem(
        plaidItem.id,
        makeFakeAdapter({ syncTransactions: oneShotSync({ modified: [correctedB] }, "cursor-2") }),
      );

      expect(result.modified).toBe(1);

      // Both rows persist with distinct fingerprints — no unhandled
      // unique-constraint error, and no silently-merged/lost transaction.
      const rows = await prisma.transaction.findMany({ where: { accountId: account.id } });
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.fingerprint)).size).toBe(2);
    });
  });
});

describe("syncPlaidItem for an investment link (Section 10.10)", () => {
  it("refreshes the balance and account type but never pulls transactions", async () => {
    seq += 1;
    const plaidItem = await prisma.plaidItem.create({
      data: {
        plaidItemId: `plaid-item-${seq}-${randomToken()}`,
        accessToken: `access-token-${seq}`,
        institutionName: "Example Brokerage",
        kind: "investment",
      },
    });
    const { account, plaidAccountId } = await makeAccount(plaidItem.id);
    const syncTransactions = vi.fn(async () => {
      throw new Error("an investment link must not call /transactions/sync");
    });
    const adapter = makeFakeAdapter({
      syncTransactions,
      getBalances: async () => [
        { plaidAccountId, currentCents: 1234567, availableCents: null, type: "investment", subtype: "brokerage" },
      ],
    });

    const result = await syncPlaidItem(plaidItem.id, adapter);

    expect(syncTransactions).not.toHaveBeenCalled();
    expect(result.inserted).toBe(0);
    const updated = await prisma.account.findUniqueOrThrow({ where: { id: account.id } });
    expect(updated.currentBalanceCents).toBe(1234567);
    expect(updated.plaidType).toBe("investment");
    const item = await prisma.plaidItem.findUniqueOrThrow({ where: { id: plaidItem.id } });
    expect(item.lastSyncedAt).not.toBeNull();
    const snapshots = await prisma.balanceSnapshot.findMany({ where: { accountId: account.id } });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].balanceCents).toBe(1234567); // an investment counts as money held, not owed
  });
});
