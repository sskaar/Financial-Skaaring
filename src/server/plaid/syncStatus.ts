/**
 * "How fresh is the data on screen" (docs/DESIGN.md §7.6).
 *
 * The dashboard's refresh control needs one timestamp for the whole app, but
 * freshness is tracked per PlaidItem (`lastSyncedAt`). With more than one
 * connected institution the honest answer is the OLDEST of them: if the bank
 * synced two minutes ago and the credit card two days ago, the numbers on
 * screen are two days stale, and reporting the newest would overstate how
 * current they are.
 *
 * A never-synced item makes the whole set unknown for the same reason — its
 * transactions have never been pulled at all.
 */
import { prisma } from "@/server/db";

export interface SyncStatus {
  /** Oldest lastSyncedAt across all connected items; null if none exist or any has never synced. */
  lastSyncedAt: Date | null;
  /** How many live bank connections exist — zero means there is nothing to refresh. */
  itemCount: number;
}

export async function getSyncStatus(): Promise<SyncStatus> {
  const items = await prisma.plaidItem.findMany({ select: { lastSyncedAt: true } });

  if (items.length === 0) {
    return { lastSyncedAt: null, itemCount: 0 };
  }

  let oldest: Date | null = null;
  for (const item of items) {
    if (item.lastSyncedAt === null) return { lastSyncedAt: null, itemCount: items.length };
    if (oldest === null || item.lastSyncedAt < oldest) oldest = item.lastSyncedAt;
  }

  return { lastSyncedAt: oldest, itemCount: items.length };
}
