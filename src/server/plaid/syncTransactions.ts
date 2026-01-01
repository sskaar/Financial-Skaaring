/**
 * Plaid sync job (docs/DESIGN.md §7.6 — read that section first). This is the
 * scheduled-task entry point that keeps a linked bank account's Transactions
 * up to date by polling Plaid's `/transactions/sync` cursor endpoint (no
 * webhooks — see §7.6's "why polling, not webhooks").
 *
 * It does ImportBatch bookkeeping, two-layer dedup (§7.6), and the "insert genuinely
 * uncategorized, then hand newly-inserted ids to categorizeNewTransactions() from one
 * layer up" seam.
 *
 * NOT wrapped in one giant `prisma.$transaction`, matching this codebase's
 * existing pragmatism (see rollForwardMonth.ts's doc comment on when a
 * transaction boundary is actually warranted vs. not). This function makes
 * *network calls* to Plaid interleaved with DB work (the cursor pagination
 * loop, then getBalances()); holding a single open DB transaction across
 * unbounded network round-trips would be actively harmful (a stalled Plaid
 * response would hold a write lock the whole time), not just unnecessary.
 */
import { prisma } from "@/server/db";
import { categorizeNewTransactions } from "@/server/categorization/categorizeNewTransactions";
import { recordBalanceSnapshots } from "@/server/wealth/snapshots";
import { decryptSecret } from "@/server/security/secrets";
import {
  realPlaidAdapter,
  type PlaidAdapter,
  type PlaidTransactionInfo,
} from "./adapter";
import { normalizeplaidTransaction } from "./normalizeTransaction";

export interface SyncPlaidItemResult {
  importBatchId: string;
  inserted: number;
  duplicates: number;
  modified: number;
  removed: number;
  insertedTransactionIds: string[];
}

/** Per-account running counters, used both for the final aggregate result and
 * to fill in each per-account ImportBatch's insertedCount/duplicateCount/
 * upgradedCount columns at the end (§7.4-style summary bookkeeping —
 * "upgradedCount" is reused here to mean "modified
 * in place," the closest existing concept to Plaid's "modified" bucket, per
 * DESIGN.md §7.6's "reusing the existing insertedCount/duplicateCount/
 * upgradedCount bookkeeping ... as-is"). */
interface AccountCounters {
  inserted: number;
  duplicates: number;
  modified: number;
}

function emptyCounters(): AccountCounters {
  return { inserted: 0, duplicates: 0, modified: 0 };
}

/**
 * Syncs one linked bank Item's transactions and balances into this app's
 * Transaction/Account tables.
 *
 * `plaidItemId` is this app's own internal `PlaidItem.id` (a cuid) — NOT
 * `PlaidItem.plaidItemId` (Plaid's own external `item_id`, a distinctly
 * different field on the same model, per docs/DESIGN.md §7.6's data model).
 * This follows the same `<entity>Id` = "that entity's own internal id"
 * convention every other top-level function in this codebase uses (e.g.
 * an `accountId` is `Account.id`). A caller iterating
 * `prisma.plaidItem.findMany()` passes `item.id` here, not `item.plaidItemId`.
 */
export async function syncPlaidItem(
  plaidItemId: string,
  adapter: PlaidAdapter = realPlaidAdapter,
): Promise<SyncPlaidItemResult> {
  // ---- Step 1: load the PlaidItem + every Account linked to it ----
  const plaidItem = await prisma.plaidItem.findUnique({ where: { id: plaidItemId } });
  if (!plaidItem) {
    throw new Error(`Unknown plaidItemId (PlaidItem.id): ${plaidItemId}`);
  }

  const accounts = await prisma.account.findMany({ where: { plaidItemId: plaidItem.id } });
  const accountIdByPlaidAccountId = new Map<string, string>();
  for (const account of accounts) {
    if (account.plaidAccountId) {
      accountIdByPlaidAccountId.set(account.plaidAccountId, account.id);
    }
  }

  /** Resolves a Plaid transaction/balance to this app's Account.id, logging
   * (and letting the caller skip) anything that doesn't match a known
   * Account under this Item — an edge case (an Item covering an account this
   * app was never told about) rather than something to crash the whole sync
   * over. */
  function resolveAccountId(plaidAccountId: string, context: string): string | null {
    const accountId = accountIdByPlaidAccountId.get(plaidAccountId);
    if (!accountId) {
      console.warn(
        `[plaid:sync] PlaidItem ${plaidItem!.id}: ${context} references unknown plaidAccountId ` +
          `${plaidAccountId} (no matching Account row) — skipping.`,
      );
    }
    return accountId ?? null;
  }

  /** Writes each account's balance + Plaid account type, then records today's snapshot (Section 10.10). */
  async function refreshBalances(): Promise<void> {
    const balances = await adapter.getBalances(decryptSecret(plaidItem!.accessToken));
    const balanceUpdatedAt = new Date();
    for (const balance of balances) {
      const accountId = resolveAccountId(balance.plaidAccountId, "balance");
      if (!accountId) continue;
      await prisma.account.update({
        where: { id: accountId },
        data: {
          currentBalanceCents: balance.currentCents,
          balanceUpdatedAt,
          ...(balance.type ? { plaidType: balance.type, plaidSubtype: balance.subtype ?? null } : {}),
        },
      });
    }
    // The Money tab's history: never let a snapshot hiccup fail a sync.
    try {
      await recordBalanceSnapshots();
    } catch (err) {
      console.error("recordBalanceSnapshots failed (sync continues):", err);
    }
  }

  // An investment-only link (a brokerage such as Example Brokerage) has no transactions to pull:
  // its balance is all the household tracks, so refresh that and stop (Section 10.10).
  if (plaidItem.kind === "investment") {
    await refreshBalances();
    await prisma.plaidItem.update({ where: { id: plaidItem.id }, data: { lastSyncedAt: new Date() } });
    return { importBatchId: "", inserted: 0, duplicates: 0, modified: 0, removed: 0, insertedTransactionIds: [] };
  }

  // ---- Step 2: cursor-paginate /transactions/sync until hasMore is false ----
  const added: PlaidTransactionInfo[] = [];
  const modified: PlaidTransactionInfo[] = [];
  const removed: { plaidTransactionId: string }[] = [];

  let cursor: string | null = plaidItem.syncCursor ?? null;
  let hasMore = true;
  while (hasMore) {
    const page = await adapter.syncTransactions(decryptSecret(plaidItem.accessToken), cursor);
    added.push(...page.added);
    modified.push(...page.modified);
    removed.push(...page.removed);
    cursor = page.nextCursor;
    hasMore = page.hasMore;
  }
  const finalCursor = cursor;

  // ---- Step 3: one ImportBatch per Account touched by added/modified rows ----
  // (ImportBatch.accountId is a required single field — §6/§7.6 — so a sync
  // spanning multiple accounts under one Item needs one batch per account,
  // not one batch for the whole run.)
  const rowCountByAccountId = new Map<string, number>();
  for (const txn of [...added, ...modified]) {
    const accountId = resolveAccountId(txn.plaidAccountId, `transaction ${txn.plaidTransactionId}`);
    if (!accountId) continue;
    rowCountByAccountId.set(accountId, (rowCountByAccountId.get(accountId) ?? 0) + 1);
  }

  const institutionLabel = plaidItem.institutionName ?? "Unknown institution";
  const batchIdByAccountId = new Map<string, string>();
  for (const [accountId, rowCount] of rowCountByAccountId) {
    const batch = await prisma.importBatch.create({
      data: {
        accountId,
        fileName: `Plaid sync — ${institutionLabel}`,
        rowCount,
        insertedCount: 0,
        duplicateCount: 0,
        upgradedCount: 0,
      },
    });
    batchIdByAccountId.set(accountId, batch.id);
  }

  const countersByAccountId = new Map<string, AccountCounters>();
  function bump(accountId: string, key: keyof AccountCounters) {
    const counters = countersByAccountId.get(accountId) ?? emptyCounters();
    counters[key] += 1;
    countersByAccountId.set(accountId, counters);
  }

  const insertedTransactionIds: string[] = [];
  let totalInserted = 0;
  let totalDuplicates = 0;
  let totalModified = 0;
  let totalRemoved = 0;

  // ---- Step 4: removed ----
  //
  // Processed BEFORE added/modified (adversarial-review fix — §7.6's dedup
  // rigor extended to a case the original design prose didn't spell out).
  // Plaid's `/transactions/sync` documents that some institutions represent
  // a pending->posted transition not as a single `modified` entry but as
  // `removed: [oldId]` + `added: [newId, same date/amount/merchant]` in the
  // SAME page. If `added` were processed first, the new row's
  // (accountId, fingerprint) lookup would find the still-present old pending
  // row (Plaid transactions have no balanceCents, so their fingerprints are
  // always "weak" per §7.3/§7.6 and collide exactly in this scenario),
  // discard the new row as a "duplicate", and then this step would delete
  // the old row out from under it — net result, the transaction vanishes
  // entirely. Deleting removed rows FIRST means that by the time
  // added/modified run, a genuinely-replaced pending row is already gone and
  // can no longer falsely satisfy a fingerprint lookup for its replacement.
  for (const r of removed) {
    const existing = await prisma.transaction.findUnique({
      where: { plaidTransactionId: r.plaidTransactionId },
      include: { receipt: true },
    });
    if (!existing) continue; // no-op — never synced locally, nothing to remove.

    if (existing.receipt) {
      console.warn(
        `[plaid:sync] PlaidItem ${plaidItem.id}: transaction ${existing.id} ` +
          `(plaidTransactionId=${r.plaidTransactionId}) was removed upstream by Plaid but has a ` +
          `reconciled receipt (${existing.receipt.id}) — keeping it rather than destroying reconciliation work.`,
      );
      continue;
    }

    await prisma.transaction.delete({ where: { id: existing.id } });
    totalRemoved += 1;
  }

  // ---- Fingerprint-collision bookkeeping for this sync run ----
  //
  // A Plaid transaction never has a balanceCents (§7.6), so its fingerprint
  // is always "weak"/provisional — same category as a pending row
  // (§7.3). Without this, a plain (accountId, fingerprint) existence check
  // would wrongly discard the second of two genuinely distinct same-day,
  // same-amount, same-merchant Plaid transactions (e.g. two identical
  // fast-food orders) as a "duplicate" of the first, permanently losing a
  // real transaction with no error surfaced.
  //
  // The mechanism is a memoized pre-run snapshot of how many rows already
  // represent a given identity, compared against a per-run occurrence index.
  // `preRunFingerprintCounts` is
  // memoized per (accountId, baseFingerprint) the first time it's seen this
  // run — which, thanks to the removed-first ordering above, already
  // reflects this run's own deletions, so a replaced pending row can never
  // count against its own replacement.
  const preRunFingerprintCounts = new Map<string, number>();
  const runOccurrenceIndex = new Map<string, number>();

  async function resolveStoredFingerprint(
    accountId: string,
    baseFingerprint: string,
  ): Promise<{ stored: string; occurrenceIndex: number; preRunCount: number }> {
    const key = `${accountId} ${baseFingerprint}`;
    let preRunCount = preRunFingerprintCounts.get(key);
    if (preRunCount === undefined) {
      preRunCount = await prisma.transaction.count({
        where: {
          accountId,
          OR: [{ fingerprint: baseFingerprint }, { fingerprint: { startsWith: `${baseFingerprint}#` } }],
        },
      });
      preRunFingerprintCounts.set(key, preRunCount);
    }
    const occurrenceIndex = runOccurrenceIndex.get(key) ?? 0;
    runOccurrenceIndex.set(key, occurrenceIndex + 1);
    const stored = occurrenceIndex === 0 ? baseFingerprint : `${baseFingerprint}#${occurrenceIndex + 1}`;
    return { stored, occurrenceIndex, preRunCount };
  }

  /**
   * Picks a fingerprint for a `modified` row's in-place update that cannot
   * collide with any OTHER transaction's (accountId, fingerprint) —
   * adversarial-review fix: unlike an insert, a modified row is always
   * written (never skipped as a duplicate of itself), so writing its
   * recomputed fingerprint unconditionally risked an unhandled Prisma
   * unique-constraint error if the correction happened to land on an
   * identity another row already holds (plausible, since Plaid fingerprints
   * are always weak — see above). That would abort the whole sync before
   * Step 9 persists the cursor, replaying the same page forever. A live
   * (non-memoized) query is deliberately used here rather than sharing the
   * memoized map above: modified rows are processed sequentially and in low
   * volume per run, so the extra query is cheap, and a live count correctly
   * reflects every write this run has already made (including this
   * function's own earlier calls) without the excludeId complexity a shared
   * memoized map would need.
   */
  async function resolveFingerprintForUpdate(
    accountId: string,
    baseFingerprint: string,
    ownTransactionId: string,
  ): Promise<string> {
    const collidingCount = await prisma.transaction.count({
      where: {
        accountId,
        id: { not: ownTransactionId },
        OR: [{ fingerprint: baseFingerprint }, { fingerprint: { startsWith: `${baseFingerprint}#` } }],
      },
    });
    return collidingCount === 0 ? baseFingerprint : `${baseFingerprint}#${collidingCount + 1}`;
  }

  /**
   * Two-layer dedup + insert (§7.6): (1) exact plaidTransactionId match, (2)
   * the shared (accountId, fingerprint) safety net against the same
   * real-world transaction stored another way — count-aware (via
   * `resolveStoredFingerprint` above) rather than a plain existence check, so
   * genuinely distinct same-identity transactions are never silently
   * dropped. Both checked explicitly BEFORE inserting, never via catching a
   * unique-constraint error. Used for both Plaid's "added" bucket and the
   * "modified but never actually seen before" fallback case (step 6).
   */
  async function insertOrDedupe(txn: PlaidTransactionInfo, accountId: string, batchId: string) {
    const existingById = await prisma.transaction.findUnique({
      where: { plaidTransactionId: txn.plaidTransactionId },
    });
    if (existingById) {
      bump(accountId, "duplicates");
      totalDuplicates += 1;
      return;
    }

    const normalized = normalizeplaidTransaction(txn, accountId);

    const { stored: storedFingerprint, occurrenceIndex, preRunCount } = await resolveStoredFingerprint(
      accountId,
      normalized.fingerprint,
    );
    if (occurrenceIndex < preRunCount) {
      // This identity is already represented by an existing row (an exact
      // duplicate, or — per the weak-fingerprint note above — the Nth of N
      // already-stored occurrences) — not a new transaction.
      bump(accountId, "duplicates");
      totalDuplicates += 1;
      return;
    }

    const created = await prisma.transaction.create({
      data: {
        accountId,
        importBatchId: batchId,
        postedDate: normalized.postedDate,
        rawDescription: normalized.rawDescription,
        normalizedDesc: normalized.normalizedDesc,
        merchant: normalized.merchant,
        amountCents: normalized.amountCents,
        balanceCents: null,
        status: normalized.status,
        fingerprint: storedFingerprint,
        plaidTransactionId: txn.plaidTransactionId,
        budgetLineId: null,
        itemCategoryId: null,
        confidence: null,
        categorizedBy: null,
        reviewed: false,
      },
    });
    bump(accountId, "inserted");
    totalInserted += 1;
    insertedTransactionIds.push(created.id);
  }

  // ---- Step 5: added ----
  for (const txn of added) {
    const accountId = resolveAccountId(txn.plaidAccountId, `added transaction ${txn.plaidTransactionId}`);
    if (!accountId) continue;
    const batchId = batchIdByAccountId.get(accountId);
    if (!batchId) continue; // unreachable: every added row's account was counted into rowCountByAccountId above.
    await insertOrDedupe(txn, accountId, batchId);
  }

  // ---- Step 6: modified ----
  for (const txn of modified) {
    const accountId = resolveAccountId(txn.plaidAccountId, `modified transaction ${txn.plaidTransactionId}`);
    if (!accountId) continue;
    const batchId = batchIdByAccountId.get(accountId);
    if (!batchId) continue; // unreachable, same as above.

    const existing = await prisma.transaction.findUnique({
      where: { plaidTransactionId: txn.plaidTransactionId },
    });

    if (!existing) {
      // Never actually synced before (edge case) — treat exactly like an
      // added transaction, including the two-layer dedup.
      await insertOrDedupe(txn, accountId, batchId);
      continue;
    }

    const normalized = normalizeplaidTransaction(txn, accountId);
    const storedFingerprint = await resolveFingerprintForUpdate(accountId, normalized.fingerprint, existing.id);
    await prisma.transaction.update({
      where: { id: existing.id },
      data: {
        importBatchId: batchId,
        postedDate: normalized.postedDate,
        rawDescription: normalized.rawDescription,
        normalizedDesc: normalized.normalizedDesc,
        merchant: normalized.merchant,
        amountCents: normalized.amountCents,
        balanceCents: null,
        status: normalized.status,
        fingerprint: storedFingerprint,
        // categorization fields intentionally omitted — preserve the
        // existing budgetLineId/itemCategoryId/confidence/categorizedBy/
        // reviewed value already on the row (§7.6, mirroring §7.4 step 6's
        // pending->posted upgrade).
      },
    });
    bump(accountId, "modified");
    totalModified += 1;
  }

  // ---- Step 7: categorize exactly the newly-inserted ids ----
  await categorizeNewTransactions(insertedTransactionIds);

  // ---- Step 8: refresh balances ----
  await refreshBalances();

  // ---- Step 9: persist the new cursor + lastSyncedAt ----
  await prisma.plaidItem.update({
    where: { id: plaidItem.id },
    data: { syncCursor: finalCursor, lastSyncedAt: new Date() },
  });

  // Final per-account ImportBatch summary counts (write the actual outcome
  // counts now that processing is done).
  for (const [accountId, batchId] of batchIdByAccountId) {
    const counters = countersByAccountId.get(accountId) ?? emptyCounters();
    await prisma.importBatch.update({
      where: { id: batchId },
      data: {
        insertedCount: counters.inserted,
        duplicateCount: counters.duplicates,
        upgradedCount: counters.modified,
      },
    });
  }

  // ---- Step 10: aggregate summary ----
  // SyncPlaidItemResult.importBatchId is a single id even though a sync can
  // create multiple ImportBatches (one per touched account, per step 3's
  // schema-driven necessity) — this returns the last one created as a
  // representative id (mainly useful for the common single-account-per-Item
  // case and for logging/linking to "an" Import-history row), while
  // inserted/duplicates/modified/removed below are aggregated across every
  // batch created this run, per this function's task brief. When no account
  // was touched at all (e.g. a no-op incremental poll), no batch exists to
  // reference and this is the empty string.
  const batchIds = [...batchIdByAccountId.values()];
  const importBatchId = batchIds.length > 0 ? batchIds[batchIds.length - 1] : "";

  return {
    importBatchId,
    inserted: totalInserted,
    duplicates: totalDuplicates,
    modified: totalModified,
    removed: totalRemoved,
    insertedTransactionIds,
  };
}
