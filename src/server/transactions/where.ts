/**
 * The Prisma `where` for the Transactions screen filters (docs/DESIGN.md §10.12). Server-only: it
 * reads provenance constants from modules that touch the database, which is why it is split from
 * filters.ts (pure, importable by Client Components).
 */
import type { Prisma } from "@/generated/prisma/client";
import { PLACEHOLDER_ACCOUNT_NAME, PLACEHOLDER_PROVENANCE } from "@/server/budget/placeholders";
import { DEPOSIT_PROVENANCE } from "@/server/categorization/deposits";
import { TRANSFER_PROVENANCE } from "@/server/categorization/transfers";
import { parseAmountSearch, resolveDateWindow, type ChicagoDay, type TransactionFilters } from "./filters";

/** `categorizedBy` is nullable, and SQL's `NOT IN` is false for NULL, so a NULL has to be allowed explicitly. */
function provenanceNotIn(values: string[]): Prisma.TransactionWhereInput {
  return { OR: [{ categorizedBy: null }, { categorizedBy: { notIn: values } }] };
}

/** The Prisma filter for these filters. Placeholder estimates (§10.9) are never included. */
export function buildWhere(filters: TransactionFilters, today: ChicagoDay): Prisma.TransactionWhereInput {
  const and: Prisma.TransactionWhereInput[] = [
    { account: { name: { not: PLACEHOLDER_ACCOUNT_NAME } } },
    provenanceNotIn([PLACEHOLDER_PROVENANCE]),
  ];

  const window = resolveDateWindow(filters, today);
  if (window.start || window.end) {
    and.push({
      postedDate: {
        ...(window.start ? { gte: window.start } : {}),
        ...(window.end ? { lt: window.end } : {}),
      },
    });
  }

  if (filters.q) {
    const or: Prisma.TransactionWhereInput[] = [
      { normalizedDesc: { contains: filters.q } },
      { rawDescription: { contains: filters.q } },
      { merchant: { contains: filters.q } },
      { note: { contains: filters.q } },
    ];
    const cents = parseAmountSearch(filters.q);
    if (cents !== null) or.push({ amountCents: { in: cents === 0 ? [0] : [cents, -cents] } });
    and.push({ OR: or });
  }

  if (filters.accountId) and.push({ accountId: filters.accountId });

  if (filters.group) {
    // Matched by group + line NAME so every month's copy of the line counts (logicalLine.ts). A
    // reconciled receipt keeps its categories on its line items, so those count too.
    const lineWhere: Prisma.BudgetLineWhereInput = {
      group: { name: filters.group },
      ...(filters.line ? { name: filters.line } : {}),
    };
    and.push({
      OR: [{ budgetLine: lineWhere }, { receipt: { lineItems: { some: { budgetLine: lineWhere } } } }],
    });
  }

  if (filters.kind === "transfer") and.push({ categorizedBy: TRANSFER_PROVENANCE });
  else if (filters.kind === "income") and.push({ categorizedBy: DEPOSIT_PROVENANCE });
  else if (filters.kind === "spending") and.push(provenanceNotIn([DEPOSIT_PROVENANCE, TRANSFER_PROVENANCE]));

  if (filters.needsReview) and.push({ reviewed: false, excludedFromBudget: false });
  if (filters.pending) and.push({ status: "pending" });
  if (filters.excluded) and.push({ excludedFromBudget: true });
  if (filters.hasReceipt) and.push({ receipt: { isNot: null } });

  return { AND: and };
}

