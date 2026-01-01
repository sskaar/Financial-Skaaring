/**
 * Records one balance snapshot per account per day (docs/DESIGN.md §10.10), so the
 * Money tab's history is real bank data from the day it starts, not only a
 * reconstruction. Stored SIGNED (a card's owed amount is negative) so later reads
 * never have to reinterpret an account's type.
 */
import { prisma } from "@/server/db";
import { currentDateInChicago } from "@/server/import/dateUtils";
import { signedBalanceCents } from "./balanceMath";

export function chicagoDayString(now: Date = new Date()): string {
  const { year, month, day } = currentDateInChicago(now);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Upserts today's snapshot for every real account that has a balance. Returns how many were written. */
export async function recordBalanceSnapshots(now: Date = new Date()): Promise<number> {
  const day = chicagoDayString(now);
  const accounts = await prisma.account.findMany({
    where: { currentBalanceCents: { not: null }, NOT: { name: "Estimates (not a real account)" } },
    select: { id: true, name: true, plaidType: true, currentBalanceCents: true },
  });
  for (const account of accounts) {
    const balanceCents = signedBalanceCents(account, account.currentBalanceCents as number);
    await prisma.balanceSnapshot.upsert({
      where: { accountId_day: { accountId: account.id, day } },
      create: { accountId: account.id, day, balanceCents },
      update: { balanceCents, capturedAt: now },
    });
  }
  return accounts.length;
}
