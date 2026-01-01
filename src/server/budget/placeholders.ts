/**
 * Placeholder ("estimate") transactions: stand-in spending that makes a month look
 * the way it really was when part of it happened somewhere the app couldn't see.
 *
 * Why it exists: the household merged more accounts into the app mid-month, so
 * November's early spending (before the merge) is missing and its buckets look
 * emptier than the month really was. A placeholder is a clearly fake charge, named
 * for what it is ("Accounts Merge Nov"), that fills an EMPTY bucket partway so the
 * budget reads realistically. It is an estimate, not data, so it is built to be
 * obvious and to come out cleanly:
 *
 *   - `categorizedBy = "placeholder"` marks every one. They sit on a dedicated
 *     account ("Estimates (not a real account)"), never a real one, hidden from
 *     Settings (it would otherwise offer to link a bank to it).
 *   - They count in the budget's spending like any charge (that is the point).
 *   - They do NOT count in the Money in & out chart, which shows real money moving
 *     (a placeholder would draw a fake cash jump); the chart notes the amount instead.
 *   - They are never offered as a match for a receipt.
 *   - `removePlaceholders` deletes them all (and the account once empty).
 *
 * Only regular spending buckets are filled. A sinking fund's plan is money SAVED,
 * not money spent, so a fake charge there would just drain its balance.
 */
import { prisma } from "@/server/db";
import { computeLineSpending } from "./computeLineSpending";

export const PLACEHOLDER_PROVENANCE = "placeholder";
export const PLACEHOLDER_ACCOUNT_NAME = "Estimates (not a real account)";

export interface PlaceholderFill {
  groupName: string;
  lineName: string;
  /** Positive cents; the transaction itself is stored negative (money out). */
  cents: number;
}

export interface FillResult {
  created: PlaceholderFill[];
  totalCents: number;
}

/**
 * For every EMPTY regular bucket in the month that has a plan, adds one placeholder
 * charge worth `fraction` of that plan (default half), dated `date`. A bucket is
 * empty when nothing is counted against it yet. Safe to run twice: a filled bucket
 * is no longer empty, so nothing is added again.
 */
export async function fillEmptyBucketsWithPlaceholders(options: {
  budgetMonthId: string;
  label: string;
  /** Must fall inside the budget month. */
  date: Date;
  fraction?: number;
}): Promise<FillResult> {
  const label = options.label.trim();
  if (label.length === 0) throw new Error("A placeholder needs a name.");
  const fraction = options.fraction ?? 0.5;
  if (!(fraction > 0 && fraction <= 1)) throw new Error("fraction must be above 0 and at most 1.");

  const month = await prisma.budgetMonth.findUniqueOrThrow({
    where: { id: options.budgetMonthId },
    include: { groups: { include: { lines: { orderBy: { sortOrder: "asc" } } }, orderBy: { sortOrder: "asc" } } },
  });
  if (options.date.getUTCFullYear() !== month.year || options.date.getUTCMonth() + 1 !== month.month) {
    throw new Error("The placeholder date must be inside this budget month.");
  }

  const toFill: { lineId: string; groupName: string; lineName: string; cents: number }[] = [];
  for (const group of month.groups) {
    for (const line of group.lines) {
      if (line.isSinkingFund || line.isSavingsPool || line.plannedCents <= 0) continue;
      if ((await computeLineSpending(line.id)).spentCents > 0) continue;
      const cents = Math.round(line.plannedCents * fraction);
      if (cents > 0) toFill.push({ lineId: line.id, groupName: group.name, lineName: line.name, cents });
    }
  }
  if (toFill.length === 0) return { created: [], totalCents: 0 };

  const account =
    (await prisma.account.findFirst({ where: { name: PLACEHOLDER_ACCOUNT_NAME } })) ??
    (await prisma.account.create({ data: { name: PLACEHOLDER_ACCOUNT_NAME } }));
  const batch = await prisma.importBatch.create({
    data: {
      accountId: account.id,
      fileName: `${label} (estimates)`,
      rowCount: toFill.length,
      insertedCount: toFill.length,
      duplicateCount: 0,
      upgradedCount: 0,
    },
  });

  await prisma.$transaction(
    toFill.map((fill) =>
      prisma.transaction.create({
        data: {
          accountId: account.id,
          importBatchId: batch.id,
          postedDate: options.date,
          rawDescription: label,
          normalizedDesc: label.toUpperCase(),
          merchant: label,
          amountCents: -fill.cents,
          status: "posted",
          fingerprint: `placeholder|${label}|${fill.lineId}`,
          budgetLineId: fill.lineId,
          confidence: 1,
          categorizedBy: PLACEHOLDER_PROVENANCE,
          reviewed: true,
        },
      }),
    ),
  );

  return {
    created: toFill.map(({ groupName, lineName, cents }) => ({ groupName, lineName, cents })),
    totalCents: toFill.reduce((sum, f) => sum + f.cents, 0),
  };
}

/**
 * Deletes every placeholder with this name, and the estimates account (with its
 * import batches) once nothing is left on it. Never touches a real transaction:
 * it only matches the placeholder provenance.
 */
export async function removePlaceholders(label: string): Promise<{ removed: number }> {
  const result = await prisma.transaction.deleteMany({
    where: { categorizedBy: PLACEHOLDER_PROVENANCE, rawDescription: label.trim() },
  });

  const account = await prisma.account.findFirst({ where: { name: PLACEHOLDER_ACCOUNT_NAME } });
  if (account && (await prisma.transaction.count({ where: { accountId: account.id } })) === 0) {
    await prisma.importBatch.deleteMany({ where: { accountId: account.id } });
    await prisma.account.delete({ where: { id: account.id } });
  }
  return { removed: result.count };
}
