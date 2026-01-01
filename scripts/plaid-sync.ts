/**
 * Plaid sync job runner (docs/DESIGN.md §7.6 — see also
 * src/server/plaid/syncTransactions.ts's own header comment for the full
 * design rationale). This is the scheduled-task entry point: it fetches
 * every linked PlaidItem and calls syncPlaidItem() on each one in turn.
 *
 * Run via `npm run plaid-sync` (wired to a scheduled job — see
 * scripts/plaid-sync.ps1 for Windows Task Scheduler). Until the household
 * finishes connecting a bank account, `PlaidItem` has zero rows and this is
 * a clean, harmless no-op.
 *
 * Per-item failures are caught and logged (mirroring
 * src/server/categorization/categorizeNewTransactions.ts's per-id try/catch
 * pattern) so one broken/revoked bank connection can't block the others
 * from syncing.
 */
import "dotenv/config";
import { prisma } from "../src/server/db";
import { syncPlaidItem } from "../src/server/plaid/syncTransactions";

async function main(): Promise<void> {
  const items = await prisma.plaidItem.findMany();

  if (items.length === 0) {
    console.log("[plaid-sync] No PlaidItem rows found — nothing to sync.");
    return;
  }

  console.log(`[plaid-sync] Syncing ${items.length} linked item(s)...`);

  for (const item of items) {
    const label = item.institutionName ?? item.id;
    try {
      const result = await syncPlaidItem(item.id);
      console.log(
        `[plaid-sync] ${label}: inserted=${result.inserted} duplicates=${result.duplicates} ` +
          `modified=${result.modified} removed=${result.removed}`,
      );
    } catch (err) {
      console.error(`[plaid-sync] ${label}: sync failed:`, err);
    }
  }
}

main()
  .catch((err) => {
    console.error("[plaid-sync] Fatal error:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
