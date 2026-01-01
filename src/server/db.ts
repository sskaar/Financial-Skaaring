/**
 * Shared Prisma client instance.
 *
 * Prisma 7 requires an explicit driver adapter even for SQLite — a bare
 * `new PrismaClient()` will not connect. See docs/DESIGN.md §3/§6 and
 * CLAUDE.md for the pinned stack (Prisma + SQLite).
 *
 * Phase 0 note: `prisma/schema.prisma` currently declares no models (that's
 * Phase 1, docs/DESIGN.md §6), so this client has no model delegates yet.
 * This file only proves the client/adapter wiring works end-to-end.
 */
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "@/generated/prisma/client";

const adapter = new PrismaBetterSqlite3({
  url: process.env.DATABASE_URL ?? "file:./dev.db",
  // better-sqlite3's `timeout` is SQLite's own busy_timeout (ms) — how long a
  // connection blocks-and-retries on SQLITE_BUSY before giving up, when
  // another connection holds the writer lock. Default is 5000ms. Per
  // DESIGN.md §1.3, two phones can hit this same server at once (e.g. one
  // syncing a bank while the other saves a budget edit); raising this gives
  // SQLite more room to wait out a momentarily busy writer instead of
  // surfacing a spurious lock error, without ever blocking this long under
  // normal (uncontended) operation. (vitest.config.mts's `fileParallelism:
  // false` is the primary fix for the *test suite's* own write contention,
  // since many files share one physical test DB — this setting is a
  // complementary, real-world production safeguard.)
  timeout: 15_000,
});

export const prisma = new PrismaClient({ adapter });
