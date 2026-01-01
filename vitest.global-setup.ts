/**
 * Vitest global setup (runs once, before any test file, in its own process).
 *
 * The dedup tests (src/server/import/ and src/server/plaid/) are
 * the highest-priority test target in CLAUDE.md and exercise real Prisma
 * queries (unique-constraint dedup checks, the ±5-day pending->posted
 * window) — a hand-rolled fake/in-memory Prisma stand-in would risk
 * diverging from real SQLite semantics on exactly the subtle cases those
 * tests need to catch. So this spins up a real, disposable SQLite file
 * (never the developer's `dev.db`), migrates it with the project's actual
 * migrations, and points `DATABASE_URL` at it for the whole test run (see
 * vitest.config.mts's `test.env`, which must use the same URL as this file).
 */
import { execSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";

// Keep this in sync with vitest.config.mts's `test.env.DATABASE_URL`.
export const VITEST_DATABASE_URL = "file:./prisma/vitest-test.db";

const TEST_DB_SIDE_FILES = [
  "prisma/vitest-test.db",
  "prisma/vitest-test.db-journal",
];

function removeTestDbFiles() {
  for (const f of TEST_DB_SIDE_FILES) {
    if (existsSync(f)) rmSync(f);
  }
}

export default function setup() {
  removeTestDbFiles();

  execSync("npx prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: VITEST_DATABASE_URL },
  });

  return function teardown() {
    removeTestDbFiles();
  };
}
