/**
 * Read queries for the Receipt Capture UI (src/app/receipts/) — pure DB
 * queries, no business logic, so the routes stay thin wrappers per
 * CLAUDE.md's module convention.
 */
import { prisma } from "@/server/db";

/** Upload page's "recent receipts" list. */
export async function listRecentReceipts() {
  return prisma.receipt.findMany({
    orderBy: { createdAt: "desc" },
    take: 25,
    include: { transaction: true, lineItems: true },
  });
}

const receiptDetailInclude = {
  transaction: true,
  lineItems: {
    include: {
      itemCategory: true,
      budgetLine: { include: { group: true } },
    },
  },
} as const;

/**
 * Receipt detail page's data — the receipt itself, its transaction (if
 * reconciled), and every line item with its assigned category/budget line
 * (docs/DESIGN.md §8.3: "the store's charge appears split across the
 * correct budget lines").
 */
export async function getReceiptDetail(id: string) {
  return prisma.receipt.findUnique({ where: { id }, include: receiptDetailInclude });
}

export type ReceiptDetail = NonNullable<Awaited<ReturnType<typeof getReceiptDetail>>>;
export type ReceiptDetailLineItem = ReceiptDetail["lineItems"][number];
