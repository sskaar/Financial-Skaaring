/**
 * The data behind the Money tab (docs/DESIGN.md §10.10): what the household has
 * now, where it sits, and how it has grown.
 *
 * History is reconstructed from posted transactions, walking back from the nearest
 * known balance (a recorded snapshot, else the account's current balance) — exact
 * as long as every transaction was captured. Before an account's first transaction
 * its opening balance is held flat (the money was there, just unseen).
 * Transfers and deposits count here: unlike the budget, this is about where money
 * IS, so moving it between accounts nets to zero across the total on its own.
 */
import { prisma } from "@/server/db";
import { PLACEHOLDER_ACCOUNT_NAME } from "@/server/budget/placeholders";
import { PLACEHOLDER_PROVENANCE } from "@/server/budget/placeholders";
import { chicagoDayString } from "./snapshots";
import {
  daysBetween,
  isLiability,
  signedBalanceCents,
  signedBalanceOnDay,
  type BalancePoint,
  type DatedAmount,
} from "./balanceMath";

export interface WealthAccount {
  id: string;
  name: string;
  institution: string | null;
  mask: string | null;
  liability: boolean;
  /** Signed: a card's owed amount is negative. */
  signedCents: number;
  balanceUpdatedAt: Date | null;
}

export interface WealthDay {
  day: string;
  netCents: number;
  /** Signed balance per account id on this day. */
  byAccount: Record<string, number>;
}

export interface Wealth {
  today: string;
  accounts: WealthAccount[];
  /** Positive balances summed. */
  holdingCents: number;
  /** Amounts owed, as a positive number. */
  owedCents: number;
  netCents: number;
  days: WealthDay[];
}

export async function getWealth(now: Date = new Date()): Promise<Wealth> {
  const today = chicagoDayString(now);
  const dbAccounts = await prisma.account.findMany({
    where: { currentBalanceCents: { not: null }, NOT: { name: PLACEHOLDER_ACCOUNT_NAME } },
    include: { balanceSnapshots: true },
    orderBy: { name: "asc" },
  });

  const accounts: WealthAccount[] = dbAccounts.map((a) => ({
    id: a.id,
    name: a.name,
    institution: (a as { institution?: string | null }).institution ?? null,
    mask: (a as { mask?: string | null }).mask ?? null,
    liability: isLiability(a),
    signedCents: signedBalanceCents(a, a.currentBalanceCents as number),
    balanceUpdatedAt: a.balanceUpdatedAt,
  }));

  const txns = await prisma.transaction.findMany({
    where: {
      status: "posted",
      accountId: { in: dbAccounts.map((a) => a.id) },
      OR: [{ categorizedBy: null }, { categorizedBy: { not: PLACEHOLDER_PROVENANCE } }],
    },
    select: { accountId: true, postedDate: true, amountCents: true },
  });
  const txnsByAccount = new Map<string, DatedAmount[]>();
  let first = today;
  for (const t of txns) {
    const day = t.postedDate.toISOString().slice(0, 10);
    if (day < first) first = day;
    const list = txnsByAccount.get(t.accountId) ?? [];
    list.push({ day, amountCents: t.amountCents });
    txnsByAccount.set(t.accountId, list);
  }
  for (const a of dbAccounts) for (const s of a.balanceSnapshots) if (s.day < first) first = s.day;

  const anchorsByAccount = new Map<string, BalancePoint[]>();
  for (const a of dbAccounts) {
    const anchors: BalancePoint[] = a.balanceSnapshots.map((s) => ({ day: s.day, signedCents: s.balanceCents }));
    // Current balance anchors today unless a snapshot already covers today.
    if (!anchors.some((p) => p.day === today)) {
      anchors.push({ day: today, signedCents: signedBalanceCents(a, a.currentBalanceCents as number) });
    }
    anchorsByAccount.set(a.id, anchors);
  }

  // Start one day BEFORE the earliest activity so the opening balance itself is on the chart.
  const opening = new Date(`${first}T00:00:00Z`);
  opening.setUTCDate(opening.getUTCDate() - 1);
  const start = opening.toISOString().slice(0, 10);

  const days: WealthDay[] = daysBetween(start < today ? start : today, today).map((day) => {
    const byAccount: Record<string, number> = {};
    let net = 0;
    for (const a of dbAccounts) {
      const v = signedBalanceOnDay(day, anchorsByAccount.get(a.id) ?? [], txnsByAccount.get(a.id) ?? []) ?? 0;
      byAccount[a.id] = v;
      net += v;
    }
    return { day, netCents: net, byAccount };
  });

  return {
    today,
    accounts,
    holdingCents: accounts.filter((a) => a.signedCents > 0).reduce((s, a) => s + a.signedCents, 0),
    owedCents: -accounts.filter((a) => a.signedCents < 0).reduce((s, a) => s + a.signedCents, 0),
    netCents: accounts.reduce((s, a) => s + a.signedCents, 0),
    days,
  };
}
