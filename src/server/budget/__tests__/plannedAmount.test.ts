import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type {
  parseDollarsToCents as ParseDollarsToCentsFn,
  updatePlannedCents as UpdatePlannedCentsFn,
} from "@/server/budget/plannedAmount";

/**
 * docs/DESIGN.md §10.5 "editing a line's planned amount" + CLAUDE.md golden
 * rule 2 (money always integer cents, never floats — reject/coerce a
 * non-integer rather than silently truncating).
 */

let prisma: PrismaClient;
let parseDollarsToCents: typeof ParseDollarsToCentsFn;
let updatePlannedCents: typeof UpdatePlannedCentsFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ parseDollarsToCents, updatePlannedCents } = await import("../plannedAmount"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("parseDollarsToCents (pure)", () => {
  it("parses a whole-dollar amount", () => {
    expect(parseDollarsToCents("125")).toBe(12500);
  });

  it("parses a full 2-decimal amount", () => {
    expect(parseDollarsToCents("125.50")).toBe(12550);
  });

  it("parses a 1-decimal amount (native number-input value like '125.5')", () => {
    expect(parseDollarsToCents("125.5")).toBe(12550);
  });

  it("parses zero", () => {
    expect(parseDollarsToCents("0")).toBe(0);
  });

  it("rejects a negative amount", () => {
    expect(() => parseDollarsToCents("-5")).toThrow();
  });

  it("rejects garbage input", () => {
    expect(() => parseDollarsToCents("abc")).toThrow();
  });

  it("rejects more than 2 decimal digits", () => {
    expect(() => parseDollarsToCents("125.505")).toThrow();
  });

  it("uses pure integer arithmetic — no floating-point drift for a value known to be lossy in binary floating point", () => {
    expect(parseDollarsToCents("0.29")).toBe(29);
    expect(parseDollarsToCents("19.9")).toBe(1990);
  });
});

let yearSeq = 90000;

async function makeBudgetLine() {
  yearSeq += 1;
  const budgetMonth = await prisma.budgetMonth.create({ data: { year: yearSeq, month: 1, status: "draft" } });
  const group = await prisma.budgetGroup.create({ data: { budgetMonthId: budgetMonth.id, name: "Group" } });
  return prisma.budgetLine.create({ data: { groupId: group.id, name: "Line", plannedCents: 0 } });
}

describe("updatePlannedCents (validated Server Action target)", () => {
  it("updates BudgetLine.plannedCents to a valid integer", async () => {
    const line = await makeBudgetLine();
    await updatePlannedCents({ budgetLineId: line.id, plannedCents: 45000 });
    const persisted = await prisma.budgetLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(persisted.plannedCents).toBe(45000);
  });

  it("rejects a non-integer plannedCents rather than silently truncating it", async () => {
    const line = await makeBudgetLine();
    await expect(updatePlannedCents({ budgetLineId: line.id, plannedCents: 450.7 })).rejects.toThrow();

    // Confirm nothing was written (not silently floored/truncated).
    const persisted = await prisma.budgetLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(persisted.plannedCents).toBe(0);
  });

  it("rejects a negative plannedCents", async () => {
    const line = await makeBudgetLine();
    await expect(updatePlannedCents({ budgetLineId: line.id, plannedCents: -100 })).rejects.toThrow();
  });
});
