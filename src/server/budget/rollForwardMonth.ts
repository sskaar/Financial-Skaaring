/**
 * Month roll-forward — docs/DESIGN.md §10.1's "create month" step, with a
 * critical correctness fix that isn't spelled out in §10.1's prose but is
 * required by §6's data model:
 *
 * BudgetLine rows are NOT shared across months — this function creates a
 * BRAND NEW BudgetLine row per month (August's "Groceries" and September's
 * "Groceries" are two different rows with different ids). But two OTHER
 * models point at a budgetLineId as a permanent snapshot, not re-derived per
 * month:
 *   - ItemCategory.budgetLineId ("default roll-up target", §6) — set once in
 *     Phase 1's seed, never touched since.
 *   - CategorizationRule.budgetLineId (§9.1/§9.2) — set whenever
 *     applyUserCorrection() creates/updates a rule.
 * Left untouched, every ItemCategory/CategorizationRule would keep pointing
 * at the SOURCE month's now-historical BudgetLine rows forever, silently
 * misdirecting every future categorization decision's spending into the
 * wrong (old) month — corrupting computeLineSpending (§10.2) from the very
 * first roll-forward onward. So this function REPOINTS both, matched by
 * (BudgetGroup.name, BudgetLine.name) — the stable, meaningful identity of a
 * line across months, since ids are deliberately per-month.
 *
 * Runs inside one prisma.$transaction so the whole roll-forward (new month +
 * cloned structure + repointing + income copy) is atomic: a half-completed
 * roll-forward would be a genuinely dangerous inconsistent state.
 *
 * §10.x Funds/Savings Pool accumulation: sinkingBalanceCents is no longer a
 * plain copy. Three cases, computed from the SOURCE month's actual spending
 * (via computeSpentCentsInTx, a transaction-scoped duplicate of
 * computeLineSpending.ts's query logic -- deliberately not calling that
 * function directly, since it uses the shared `prisma` client rather than
 * this transaction's `tx`, and mixing connections inside one $transaction
 * risks a SQLite lock):
 *   1. A regular line (!isSinkingFund): unaffected.
 *   2. A real Fund (isSinkingFund && !isSavingsPool): its own leftover
 *      (plannedCents - spentCents) banks into its own balance.
 *   3. The Savings Pool (isSavingsPool): banks the SIGNED sum of
 *      (plannedCents - spentCents) across every regular line this month --
 *      an overspent line legitimately offsets another line's underspend
 *      (that overspend was paid for by real money), so lines are summed
 *      net, never floored at 0 individually first.
 */
import { prisma } from "@/server/db";
import { getMonthDateRange, nextCalendarMonth, shiftDateToMonth } from "@/server/import/dateUtils";
import { spendCents } from "./chargedCents";
import { sameLogicalLineIds } from "./logicalLine";

export interface RollForwardResult {
  budgetMonthId: string;
  year: number;
  month: number;
}

export class DuplicateBudgetMonthError extends Error {}

/**
 * This transaction does several sequential round trips (one create per
 * cloned group/line, two updateMany calls per repointed line, one create per
 * income row) — comfortably fast in production against a single-household
 * SQLite file, but Prisma's 5s default `timeout`/2s default `maxWait` can be
 * tight under the Vitest suite's own heavy WRITE concurrency (many test
 * files sharing one physical SQLite file per vitest.global-setup.ts).
 * Generous, harmless-in-production values here trade nothing for real usage
 * (a month roll-forward happens once a month, never time-critical) while
 * making the operation robust against transient lock contention.
 */
const ROLL_FORWARD_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 20_000 };

export async function rollForwardMonth(sourceBudgetMonthId: string): Promise<RollForwardResult> {
  return prisma.$transaction(async (tx) => {
    const source = await tx.budgetMonth.findUniqueOrThrow({
      where: { id: sourceBudgetMonthId },
      include: {
        groups: { orderBy: { sortOrder: "asc" }, include: { lines: { orderBy: { sortOrder: "asc" } } } },
        incomes: true,
      },
    });

    const { year: newYear, month: newMonth } = nextCalendarMonth(source.year, source.month);

    // §6's @@unique([year, month]) would catch this at the DB level, but a
    // raw Prisma unique-constraint violation is not a "clear error" for the
    // UI — surface a specific, catchable error instead (this phase's brief).
    const existingMonth = await tx.budgetMonth.findUnique({
      where: { year_month: { year: newYear, month: newMonth } },
    });
    if (existingMonth) {
      throw new DuplicateBudgetMonthError(
        `A BudgetMonth for ${newYear}-${String(newMonth).padStart(2, "0")} already exists — cannot roll forward again.`,
      );
    }

    const newBudgetMonth = await tx.budgetMonth.create({
      data: { year: newYear, month: newMonth, status: "draft" },
    });

    // Transaction-scoped duplicate of computeLineSpending.ts's query logic —
    // see this file's header for why it isn't called directly.
    const { start, end } = getMonthDateRange(source.year, source.month);
    async function computeSpentCentsInTx(budgetLineId: string): Promise<number> {
      // Any month's copy of this line, as in computeLineSpending.ts (logicalLine.ts).
      const lineIds = await sameLogicalLineIds(tx, budgetLineId);
      const candidateTransactions = await tx.transaction.findMany({
        // excludedFromBudget mirrors computeLineSpending.ts: one-off spending
        // the household kept out of the budget must not shrink the Pool sweep.
        where: {
          budgetLineId: { in: lineIds },
          status: "posted",
          // Month a charge counts in: its "counts toward" month, else the month it
          // posted in (mirrors computeLineSpending.ts).
          OR: [
            { countsTowardMonth: null, postedDate: { gte: start, lt: end } },
            { countsTowardMonth: { gte: start, lt: end } },
          ],
          excludedFromBudget: false,
        },
        include: { receipt: true },
      });
      const transactionSumCents = candidateTransactions
        .filter((t) => t.receipt === null || t.receipt.status !== "reconciled")
        .reduce((sum, t) => sum + spendCents(t), 0);

      const qualifyingLineItems = await tx.receiptLineItem.findMany({
        where: {
          budgetLineId: { in: lineIds },
          receipt: {
            status: "reconciled",
            transaction: {
              excludedFromBudget: false,
              OR: [
                { countsTowardMonth: null, postedDate: { gte: start, lt: end } },
                { countsTowardMonth: { gte: start, lt: end } },
              ],
            },
          },
        },
      });
      const lineItemSumCents = qualifyingLineItems.reduce((sum, item) => sum + item.lineTotalCents, 0);

      return transactionSumCents + lineItemSumCents;
    }

    // Pass 1: every regular line's (plannedCents - spentCents) nets into the
    // Savings Pool's sweep total (§10.x) — computed up front since the Pool
    // line itself may be encountered before or after other groups/lines
    // while cloning below.
    let poolSweepCents = 0;
    for (const group of source.groups) {
      for (const line of group.lines) {
        if (!line.isSinkingFund) {
          const spentCents = await computeSpentCentsInTx(line.id);
          poolSweepCents += line.plannedCents - spentCents;
        }
      }
    }

    // old BudgetLine.id -> new BudgetLine.id, built while cloning below —
    // this is the map the REPOINTING_ARCHITECTURE step keys off of.
    const lineIdMap = new Map<string, string>();

    for (const group of source.groups) {
      const newGroup = await tx.budgetGroup.create({
        data: { budgetMonthId: newBudgetMonth.id, name: group.name, sortOrder: group.sortOrder },
      });

      for (const line of group.lines) {
        let newSinkingBalanceCents = line.sinkingBalanceCents;
        if (line.isSavingsPool) {
          newSinkingBalanceCents = line.sinkingBalanceCents + poolSweepCents;
        } else if (line.isSinkingFund) {
          const spentCents = await computeSpentCentsInTx(line.id);
          newSinkingBalanceCents = line.sinkingBalanceCents + line.plannedCents - spentCents;
        }

        const newLine = await tx.budgetLine.create({
          data: {
            groupId: newGroup.id,
            name: line.name,
            plannedCents: line.plannedCents,
            isSinkingFund: line.isSinkingFund,
            isSavingsPool: line.isSavingsPool,
            sinkingBalanceCents: newSinkingBalanceCents,
            icon: line.icon,
            targetCents: line.targetCents,
            sortOrder: line.sortOrder,
          },
        });
        lineIdMap.set(line.id, newLine.id);
      }
    }

    // Repoint ItemCategory.budgetLineId and CategorizationRule.budgetLineId
    // for every row currently pointing at one of the SOURCE month's lines,
    // to that line's newly-created counterpart. (A rule's itemCategoryId, if
    // set, needs no update — only its own direct budgetLineId does, matching
    // how ruleMatch.ts stores/reads it.)
    for (const [oldLineId, newLineId] of lineIdMap) {
      await tx.itemCategory.updateMany({
        where: { budgetLineId: oldLineId },
        data: { budgetLineId: newLineId },
      });
      await tx.categorizationRule.updateMany({
        where: { budgetLineId: oldLineId },
        data: { budgetLineId: newLineId },
      });
    }

    // Extra income (a bonus, a third paycheck added by hand) was a one-off for the
    // source month and is not part of the plan, so it is not carried forward.
    for (const income of source.incomes.filter((i) => !i.isExtra)) {
      await tx.income.create({
        data: {
          budgetMonthId: newBudgetMonth.id,
          source: income.source,
          expectedCents: income.expectedCents,
          // Shifted forward into the new month (clamped to its last day) —
          // copying the literal old date unchanged would still say the old
          // month, which is useless for planning next month (this phase's brief).
          expectedDate: income.expectedDate ? shiftDateToMonth(income.expectedDate, newYear, newMonth) : null,
          // Nothing has been received in the new month yet.
          actualCents: null,
          receivedDate: null,
        },
      });
    }

    return { budgetMonthId: newBudgetMonth.id, year: newYear, month: newMonth };
  }, ROLL_FORWARD_TRANSACTION_OPTIONS);
}
