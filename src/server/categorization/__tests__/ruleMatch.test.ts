import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type { findRuleMatch as FindRuleMatchFn } from "@/server/categorization/ruleMatch";
import {
  CONFIDENCE_MERCHANT_CONTAINS,
  CONFIDENCE_MERCHANT_EXACT,
} from "@/server/categorization/constants";

/**
 * §9.1 step 1 (rule lookup) — the highest-priority test target alongside
 * dedup/budget math per CLAUDE.md. `prisma`/`findRuleMatch` are imported
 * dynamically inside beforeAll for the same reason as the Phase 2 import
 * tests: src/server/db.ts reads DATABASE_URL at module-evaluation time, so
 * nothing that transitively imports it may be imported before that env var
 * is set.
 *
 * CategorizationRule is a GLOBAL table — unlike Transaction (scoped by
 * accountId), it has no per-test isolation boundary, and every test file in
 * this suite shares one physical SQLite database (see
 * vitest.global-setup.ts) with Vitest running test files in parallel. Every
 * `pattern` created here therefore embeds `randomToken()` so it can never
 * collide with a pattern created by this file's other tests OR by a
 * completely different test file running concurrently.
 */

let prisma: PrismaClient;
let findRuleMatch: typeof FindRuleMatchFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ findRuleMatch } = await import("@/server/categorization/ruleMatch"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seq = 4000;
async function makeBudgetLine() {
  seq += 1;
  const budgetMonth = await prisma.budgetMonth.create({
    data: { year: seq, month: 1, status: "draft" },
  });
  const group = await prisma.budgetGroup.create({
    data: { budgetMonthId: budgetMonth.id, name: "Test Group" },
  });
  return prisma.budgetLine.create({ data: { groupId: group.id, name: "Test Line" } });
}

/** Globally-unique token for building collision-proof rule patterns. */
function randomToken(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

describe("findRuleMatch (§9.1 step 1)", () => {
  it("returns null when no rule matches at all", async () => {
    const result = await findRuleMatch(`NO RULE FOR THIS ${randomToken()}`);
    expect(result).toBeNull();
  });

  it("merchant_exact beats merchant_contains when both could match, at 0.98 confidence", async () => {
    const exactLine = await makeBudgetLine();
    const containsLine = await makeBudgetLine();
    const token = randomToken();
    const exactPattern = `STEAMGAMES${token}.COM`;
    const containsPattern = `STEAMGAMES${token}`; // substring of exactPattern

    const containsRule = await prisma.categorizationRule.create({
      data: { matchType: "merchant_contains", pattern: containsPattern, budgetLineId: containsLine.id },
    });
    const exactRule = await prisma.categorizationRule.create({
      data: { matchType: "merchant_exact", pattern: exactPattern, budgetLineId: exactLine.id },
    });

    const result = await findRuleMatch(exactPattern);
    expect(result).not.toBeNull();
    expect(result?.budgetLineId).toBe(exactLine.id);
    expect(result?.confidence).toBe(CONFIDENCE_MERCHANT_EXACT);
    expect(result?.ruleId).toBe(exactRule.id);

    // hitCount/lastUsedAt increment on the WINNING rule only.
    const updatedExact = await prisma.categorizationRule.findUniqueOrThrow({
      where: { id: exactRule.id },
    });
    expect(updatedExact.hitCount).toBe(1);
    expect(updatedExact.lastUsedAt).not.toBeNull();

    const updatedContains = await prisma.categorizationRule.findUniqueOrThrow({
      where: { id: containsRule.id },
    });
    expect(updatedContains.hitCount).toBe(0);
    expect(updatedContains.lastUsedAt).toBeNull();
  });

  it("falls back to merchant_contains/keyword at 0.90 confidence when no exact rule exists", async () => {
    const line = await makeBudgetLine();
    const pattern = `COFFEEHUT${randomToken()}`;
    const rule = await prisma.categorizationRule.create({
      data: { matchType: "merchant_contains", pattern, budgetLineId: line.id },
    });

    const result = await findRuleMatch(`POS ${pattern} SAN DIEGO CA`);
    expect(result).not.toBeNull();
    expect(result?.budgetLineId).toBe(line.id);
    expect(result?.confidence).toBe(CONFIDENCE_MERCHANT_CONTAINS);

    const updated = await prisma.categorizationRule.findUniqueOrThrow({ where: { id: rule.id } });
    expect(updated.hitCount).toBe(1);
  });

  it("treats keyword rules the same as merchant_contains rules (both 0.90, substring match)", async () => {
    const line = await makeBudgetLine();
    const pattern = `MILK${randomToken()}`;
    await prisma.categorizationRule.create({
      data: { matchType: "keyword", pattern, budgetLineId: line.id },
    });

    const result = await findRuleMatch(`WHOLE ${pattern} GALLON`);
    expect(result).not.toBeNull();
    expect(result?.confidence).toBe(CONFIDENCE_MERCHANT_CONTAINS);
    expect(result?.budgetLineId).toBe(line.id);
  });

  it("picks the longest matching substring pattern when multiple contains-rules could match (deterministic tie-break)", async () => {
    const shortLine = await makeBudgetLine();
    const longLine = await makeBudgetLine();
    const token = randomToken();
    const shortPattern = `STEAM${token}`;
    const longPattern = `STEAM${token}GAMES`; // contains shortPattern
    await prisma.categorizationRule.create({
      data: { matchType: "merchant_contains", pattern: shortPattern, budgetLineId: shortLine.id },
    });
    await prisma.categorizationRule.create({
      data: { matchType: "merchant_contains", pattern: longPattern, budgetLineId: longLine.id },
    });

    const result = await findRuleMatch(`${longPattern}.COM BELLEVUE WA`);
    expect(result?.budgetLineId).toBe(longLine.id);
  });

  it("resolves a rule that targets a BudgetLine directly (itemCategoryId null — Rent-style item)", async () => {
    const rentLine = await makeBudgetLine();
    const pattern = `RENT PAYMENT ${randomToken()}`;
    await prisma.categorizationRule.create({
      data: { matchType: "merchant_exact", pattern, budgetLineId: rentLine.id },
    });

    const result = await findRuleMatch(pattern);
    expect(result?.itemCategoryId).toBeNull();
    expect(result?.budgetLineId).toBe(rentLine.id);
  });
});
