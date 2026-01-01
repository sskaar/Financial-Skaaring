import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type {
  getRecentUsage as GetRecentUsageFn,
  getUsageSummary as GetUsageSummaryFn,
  recordAiUsage as RecordAiUsageFn,
} from "@/server/ai/usageStats";

/**
 * docs/DESIGN.md §11.1's AI usage/cost persistence (src/server/ai/usageStats.ts,
 * backed by the `AiUsageLog` model). Uses the real test database — same
 * beforeAll pattern as src/server/receipts/__tests__/processReceipt.test.ts:
 * `DATABASE_URL` must be set BEFORE any dynamic `import()` of the modules
 * under test, since ESM import hoisting means a top-level `import` would
 * already have opened src/server/db.ts's Prisma client against the wrong
 * database (a real, previously-hit bug in this codebase).
 *
 * This file is the ONLY writer of `AiUsageLog` rows anywhere in the test
 * suite (every other test exercises `categorizeItem`/`extractReceipt` via a
 * FAKE AiAdapter, never the real one, so `recordAiUsage` is never reached
 * from other files). Even so, tests below don't lean on that fact for
 * correctness: every assertion isolates its own rows with a `since` bound or
 * a distinctive fixed-future `occurredAt`, so results can't be polluted by
 * rows any other test in this file created — except the very first test,
 * which specifically wants to observe the pre-any-insert empty state and so
 * must run (and does run — Vitest executes `it`s within one file in
 * declaration order) before this file writes its own first row.
 */

let prisma: PrismaClient;
let recordAiUsage: typeof RecordAiUsageFn;
let getUsageSummary: typeof GetUsageSummaryFn;
let getRecentUsage: typeof GetRecentUsageFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ recordAiUsage, getUsageSummary, getRecentUsage } = await import("@/server/ai/usageStats"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

// This file's rows use a model string with no listed price ("usage-stats-test-model"),
// which models.ts prices at the most expensive known rate (Opus: $5 in / $25 out per
// million). Hand-written here, not imported, so the test can catch the rates drifting.
function expectedCostUsd(inputTokens: number, outputTokens: number): number {
  return (inputTokens / 1_000_000) * 5 + (outputTokens / 1_000_000) * 25;
}

describe("usageStats (§11.1 AI usage/cost persistence)", () => {
  // Must run first (see file header) — asserts the genuine pre-any-insert
  // empty-table state, before any other test in this file writes a row.
  it("getUsageSummary returns all zeros (and doesn't throw) when there is no usage data yet", async () => {
    const summary = await getUsageSummary();
    expect(summary).toEqual({
      totalInputTokens: 0,
      totalOutputTokens: 0,
      estimatedCostUsd: 0,
      callCount: 0,
      byOperation: [],
    });
  });

  it("recordAiUsage persists a row with the right operation/model/token fields", async () => {
    await recordAiUsage("categorizeItem", "usage-stats-test-model", 111, 222);

    const row = await prisma.aiUsageLog.findFirstOrThrow({
      where: { model: "usage-stats-test-model", inputTokens: 111, outputTokens: 222 },
    });
    expect(row.operation).toBe("categorizeItem");
    expect(row.model).toBe("usage-stats-test-model");
    expect(row.inputTokens).toBe(111);
    expect(row.outputTokens).toBe(222);
    expect(row.occurredAt).toBeInstanceOf(Date);
  });

  it("getUsageSummary aggregates tokens and computes cost correctly across multiple rows spanning both operations", async () => {
    // A fixed, far-future baseline — fully isolated from every other test's
    // rows (including this file's own) via the `since` filter below, with no
    // dependency on wall-clock timing.
    const baseline = new Date("2030-01-01T00:00:00Z");

    const rows: { operation: string; inputTokens: number; outputTokens: number }[] = [
      { operation: "categorizeItem", inputTokens: 1000, outputTokens: 200 },
      { operation: "categorizeItem", inputTokens: 3000, outputTokens: 400 },
      { operation: "extractReceipt", inputTokens: 50000, outputTokens: 8000 },
    ];
    for (const [i, row] of rows.entries()) {
      await prisma.aiUsageLog.create({
        data: {
          ...row,
          model: "usage-stats-test-model",
          occurredAt: new Date(baseline.getTime() + i * 1000),
        },
      });
    }

    const summary = await getUsageSummary(baseline);

    const totalInputTokens = 1000 + 3000 + 50000;
    const totalOutputTokens = 200 + 400 + 8000;
    expect(summary.callCount).toBe(3);
    expect(summary.totalInputTokens).toBe(totalInputTokens);
    expect(summary.totalOutputTokens).toBe(totalOutputTokens);
    expect(summary.estimatedCostUsd).toBeCloseTo(expectedCostUsd(totalInputTokens, totalOutputTokens), 10);

    const categorizeItem = summary.byOperation.find((o) => o.operation === "categorizeItem");
    expect(categorizeItem).toMatchObject({
      operation: "categorizeItem",
      inputTokens: 4000,
      outputTokens: 600,
      callCount: 2,
    });
    // Summed per row, so compare to the aggregate's cost within float rounding.
    expect(categorizeItem?.estimatedCostUsd).toBeCloseTo(expectedCostUsd(4000, 600), 10);

    const extractReceipt = summary.byOperation.find((o) => o.operation === "extractReceipt");
    expect(extractReceipt).toMatchObject({
      operation: "extractReceipt",
      inputTokens: 50000,
      outputTokens: 8000,
      callCount: 1,
    });
    expect(extractReceipt?.estimatedCostUsd).toBeCloseTo(expectedCostUsd(50000, 8000), 10);
  });

  it("prices each row at its own model's rate, so switching models never re-prices history", async () => {
    // Its own fixed far-future baseline, later than the 2030 ones the other tests use, so
    // this sums only this test's two rows.
    const baseline = new Date("2031-01-01T00:00:00Z");
    await prisma.aiUsageLog.createMany({
      data: [
        // Before the switch: categorizing ran on Opus ($5 / $25 per million).
        { operation: "categorizeItem", model: "claude-opus-5", inputTokens: 1_000_000, outputTokens: 1_000_000, occurredAt: baseline },
        // After the switch: Haiku 5.5 ($0.10 / $0.50 per million).
        { operation: "categorizeItem", model: "claude-haiku-5-5", inputTokens: 1_000_000, outputTokens: 1_000_000, occurredAt: new Date(baseline.getTime() + 1000) },
      ],
    });

    const summary = await getUsageSummary(baseline);

    // $30.00 for the Opus row + $0.60 for the Haiku row. Pricing both at one rate
    // would give $60.00 or $1.20.
    expect(summary.estimatedCostUsd).toBeCloseTo(30.6, 10);
    expect(summary.byOperation.find((o) => o.operation === "categorizeItem")?.estimatedCostUsd).toBeCloseTo(30.6, 10);
  });

  it('the "since" filter excludes rows recorded before it', async () => {
    // A separate fixed baseline from the aggregation test above, so the two
    // tests' date windows can never overlap regardless of execution order.
    const before = new Date("2031-06-01T00:00:00Z");
    const cutoff = new Date("2031-06-02T00:00:00Z");
    const after = new Date("2031-06-03T00:00:00Z");

    await prisma.aiUsageLog.create({
      data: { operation: "categorizeItem", model: "m", inputTokens: 10, outputTokens: 1, occurredAt: before },
    });
    await prisma.aiUsageLog.create({
      data: { operation: "categorizeItem", model: "m", inputTokens: 20, outputTokens: 2, occurredAt: after },
    });

    const summary = await getUsageSummary(cutoff);

    // Only the `after` row should count — the `before` row is excluded.
    expect(summary.callCount).toBe(1);
    expect(summary.totalInputTokens).toBe(20);
    expect(summary.totalOutputTokens).toBe(2);
  });

  it("getRecentUsage returns the most recent rows, newest first", async () => {
    const older = new Date("2050-01-01T00:00:00Z");
    const newer = new Date("2050-01-02T00:00:00Z");

    await prisma.aiUsageLog.create({
      data: { operation: "categorizeItem", model: "m", inputTokens: 1, outputTokens: 1, occurredAt: older },
    });
    await prisma.aiUsageLog.create({
      data: { operation: "extractReceipt", model: "m", inputTokens: 2, outputTokens: 2, occurredAt: newer },
    });

    const recent = await getRecentUsage(2);
    expect(recent).toHaveLength(2);
    expect(recent[0].occurredAt.getTime()).toBe(newer.getTime());
    expect(recent[0].operation).toBe("extractReceipt");
    expect(recent[1].occurredAt.getTime()).toBe(older.getTime());
    expect(recent[1].operation).toBe("categorizeItem");
  });
});
