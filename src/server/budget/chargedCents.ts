/**
 * What a transaction actually costs its budget line (docs/DESIGN.md §10.2):
 * the bank charge minus whatever the household recouped elsewhere
 * (`Transaction.recoupCents`) — $511 out, $300 won back → $211 charged.
 *
 * The single place that arithmetic lives: computeLineSpending.ts and
 * rollForwardMonth.ts's transaction-scoped copy both call it, so the dashboard
 * and the Savings Pool sweep can't disagree about a recouped charge.
 *
 * Clamped at 0 even though `setRecoup` refuses a recoup larger than the charge,
 * so a bad row can never turn a charge into negative spending.
 */
export function chargedCents(transaction: { amountCents: number; recoupCents: number }): number {
  const chargeCents = Math.abs(transaction.amountCents);
  return chargeCents - Math.min(Math.max(transaction.recoupCents, 0), chargeCents);
}

/**
 * What a transaction adds to its budget line's `spentCents`, signed: a debit
 * adds what it charged (see chargedCents), and a credit assigned to the line
 * SUBTRACTS — a reversed fee or a refund is money back, not more spending.
 * This used to take abs() of everything, so a $35 reversal filed under Fuel
 * raised Fuel's spend by $35. A line's net spend can therefore go below zero if
 * refunds exceed purchases, which is the true picture.
 */
export function spendCents(transaction: { amountCents: number; recoupCents: number }): number {
  if (transaction.amountCents < 0) return chargedCents(transaction);
  if (transaction.amountCents === 0) return 0;
  return -transaction.amountCents;
}
