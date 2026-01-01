/**
 * AI token-usage/cost persistence + aggregation (docs/DESIGN.md §11.1's "Log
 * token usage per call for cost visibility... make this visible in
 * settings"). Backs the /settings page (src/app/settings/page.tsx).
 *
 * Per CLAUDE.md golden rule 5 (never store computed totals — derive by
 * query): this file stores only raw per-call token counts in `AiUsageLog`
 * (prisma/schema.prisma). `estimatedCostUsd` is never persisted anywhere —
 * it's computed here, at query time, from those raw counts using
 * src/server/ai/models.ts's per-model rates (the same ones the adapter uses for
 * its console.log cost line, so the two can never drift apart).
 *
 * Each row is priced at ITS OWN model's rate (the row records which model ran),
 * so a model change never re-prices history: calls made on Opus before the
 * switch to Haiku still cost what they cost.
 */
import { prisma } from "@/server/db";
import { estimateCostUsd } from "@/server/ai/models";

// Re-exported so callers needing one row's cost (e.g. the /settings "recent
// calls" table) use the shared formula instead of their own copy of the rates.
export { estimateCostUsd };

/**
 * Persists one AI call's token usage. This is observability, not critical
 * path: the whole body is wrapped in try/catch, and any failure is logged
 * and swallowed — a broken usage-log write must NEVER cause a real
 * categorization/extraction call to fail. Callers (src/server/ai/adapter.ts)
 * deliberately call this fire-and-forget (`void recordAiUsage(...)`, not
 * awaited) for the same reason: it must never add latency to a user-facing
 * AI call.
 */
export async function recordAiUsage(
  operation: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
): Promise<void> {
  try {
    await prisma.aiUsageLog.create({
      data: { operation, model, inputTokens, outputTokens },
    });
  } catch (err) {
    console.error("[ai:usageStats] failed to record AI usage:", err);
  }
}

export interface UsageByOperation {
  operation: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  callCount: number;
}

export interface UsageSummary {
  totalInputTokens: number;
  totalOutputTokens: number;
  estimatedCostUsd: number;
  callCount: number;
  byOperation: UsageByOperation[];
}

const EMPTY_SUMMARY: UsageSummary = {
  totalInputTokens: 0,
  totalOutputTokens: 0,
  estimatedCostUsd: 0,
  callCount: 0,
  byOperation: [],
};

/**
 * Aggregates `AiUsageLog` rows (optionally only those at/after `since`) by
 * operation, and computes estimated cost from the raw token counts — never
 * from a stored total (CLAUDE.md golden rule 5).
 */
export async function getUsageSummary(since?: Date): Promise<UsageSummary> {
  const rows = await prisma.aiUsageLog.findMany({
    where: since ? { occurredAt: { gte: since } } : undefined,
    select: { operation: true, model: true, inputTokens: true, outputTokens: true },
  });

  if (rows.length === 0) {
    return EMPTY_SUMMARY;
  }

  const byOperationMap = new Map<
    string,
    { inputTokens: number; outputTokens: number; costUsd: number; callCount: number }
  >();
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;

  for (const row of rows) {
    const rowCostUsd = estimateCostUsd(row.model, row.inputTokens, row.outputTokens);
    totalInputTokens += row.inputTokens;
    totalOutputTokens += row.outputTokens;
    totalCostUsd += rowCostUsd;

    const existing = byOperationMap.get(row.operation) ?? {
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      callCount: 0,
    };
    existing.inputTokens += row.inputTokens;
    existing.outputTokens += row.outputTokens;
    existing.costUsd += rowCostUsd;
    existing.callCount += 1;
    byOperationMap.set(row.operation, existing);
  }

  const byOperation: UsageByOperation[] = Array.from(byOperationMap.entries()).map(
    ([operation, agg]) => ({
      operation,
      inputTokens: agg.inputTokens,
      outputTokens: agg.outputTokens,
      estimatedCostUsd: agg.costUsd,
      callCount: agg.callCount,
    }),
  );

  return {
    totalInputTokens,
    totalOutputTokens,
    estimatedCostUsd: totalCostUsd,
    callCount: rows.length,
    byOperation,
  };
}

export interface RecentUsageEntry {
  id: string;
  operation: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  occurredAt: Date;
}

/** Most recent `limit` AiUsageLog rows, newest first, for a "recent calls" list. */
export async function getRecentUsage(limit: number): Promise<RecentUsageEntry[]> {
  return prisma.aiUsageLog.findMany({
    orderBy: { occurredAt: "desc" },
    take: limit,
    select: {
      id: true,
      operation: true,
      model: true,
      inputTokens: true,
      outputTokens: true,
      occurredAt: true,
    },
  });
}
