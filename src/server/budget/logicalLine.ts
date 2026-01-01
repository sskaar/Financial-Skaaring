/**
 * A budget line exists as one row PER MONTH (§10.1: each BudgetMonth owns a full
 * copy of its groups and lines), but to the household "Food / Groceries" is one
 * line that simply recurs. This resolves a month's line to ALL of its
 * month-copies, matched by group name + line name — the same identity
 * rollForwardMonth already uses to repoint rules when it clones a month.
 *
 * Why spending needs it: a categorization (a rule, a history match, the AI, the
 * picker) stores ONE `budgetLineId`, and that is always the latest month's copy,
 * whatever date the charge is. A September charge therefore points at October's
 * "Groceries". Counting only charges whose `budgetLineId` is this exact row (as
 * computeLineSpending used to) put that charge in neither month: October's line
 * ignores it by date, and September's line isn't the row it points at. In one
 * household's data that hid 124 charges ($7.6K) from every month. Matching by
 * logical line lets the charge's DATE choose its month, which is what "a
 * transaction belongs to the month it happened in" means.
 *
 * Group name is part of the identity because line names repeat across groups
 * ("Insurance" is under both Transportation and Health).
 */
import type { Prisma } from "@/generated/prisma/client";

/** Anything with a `budgetLine` delegate: the Prisma client, or a transaction client. */
export type BudgetLineClient = { budgetLine: Prisma.TransactionClient["budgetLine"] };

/** Ids of every month's copy of this budget line, including itself. */
export async function sameLogicalLineIds(client: BudgetLineClient, budgetLineId: string): Promise<string[]> {
  const line = await client.budgetLine.findUniqueOrThrow({
    where: { id: budgetLineId },
    select: { id: true, name: true, group: { select: { name: true } } },
  });
  const copies = await client.budgetLine.findMany({
    where: { name: line.name, group: { name: line.group.name } },
    select: { id: true },
  });
  const ids = copies.map((copy) => copy.id);
  // The line itself always counts, even if a name collision somehow excluded it.
  return ids.includes(line.id) ? ids : [...ids, line.id];
}
