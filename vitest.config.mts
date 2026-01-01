import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Minimal Vitest config for Phase 0. `resolve.tsconfigPaths` reads
// tsconfig.json's "@/*" -> "./src/*" alias automatically (Vite's native
// replacement for the `vite-tsconfig-paths` plugin). `react()` + jsdom are
// wired up now so Phase 1+ component tests don't require reconfiguring this
// file later.
export default defineConfig({
  plugins: [react()],
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    environment: "jsdom",
    // Points src/server/db.ts's Prisma client at a disposable test SQLite
    // file for the whole run (see vitest.global-setup.ts, which migrates
    // it) rather than the developer's real dev.db.
    env: {
      DATABASE_URL: "file:./prisma/vitest-test.db",
    },
    globalSetup: ["./vitest.global-setup.ts"],
    // Every DB-backed test file shares ONE physical SQLite file (see
    // vitest.global-setup.ts) — the established convention throughout this
    // suite (every such file picks a synthetic, ever-incrementing "year" per
    // test specifically to avoid @@unique collisions with other files' rows
    // in that shared DB). Vitest's default file-level parallelism runs many
    // files concurrently in separate worker threads, each opening its own
    // connection to that same file; under SQLite's single-writer model this
    // caused real, intermittent lock-contention timeouts once a
    // multi-statement interactive transaction existed (Phase 5's
    // rollForwardMonth, which sequentially clones every group/line/repointed
    // FK inside one held transaction — long enough to occasionally lose the
    // race against other files' concurrent writes). Since the DB is already
    // architecturally shared/serialized in intent, run test FILES
    // sequentially to remove cross-file write contention entirely, rather
    // than continuing to chase larger and larger per-call timeouts.
    fileParallelism: false,
  },
});
