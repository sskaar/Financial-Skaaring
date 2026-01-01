/**
 * Pure math for the Money tab's composition bar: how the money held splits across accounts.
 *
 * Only money held counts (positive balances). What is owed is not a piece of what the
 * household has, so it stays out of the whole, and accounts at $0 draw nothing.
 *
 * Colors follow the account, not its rank (a filter or a new balance must never repaint
 * the others): each account takes a fixed palette slot from its place in the alphabetical
 * list of asset accounts. Past `MAX_PARTS` the smallest are folded into "Other".
 */
export const MAX_PARTS = 6;

export interface CompositionInput {
  id: string;
  name: string;
  signedCents: number;
}

export interface CompositionPart {
  key: string;
  /** null for the folded "Other" part. */
  accountId: string | null;
  name: string;
  cents: number;
  /** Whole percent; the parts of one composition always sum to 100. */
  sharePercent: number;
  /** Palette slot 1..MAX_PARTS, or null for "Other" (drawn in a neutral). */
  slot: number | null;
}

export interface Composition {
  totalCents: number;
  /** Largest first, drawn left to right. */
  parts: CompositionPart[];
  /** Every asset account's slot, including those too small to draw, for list swatches. */
  slotByAccountId: Record<string, number | null>;
}

export function composeAssets(accounts: ReadonlyArray<CompositionInput>): Composition {
  const assets = accounts.filter((a) => a.signedCents >= 0);
  const stable = [...assets].sort((a, b) => a.name.localeCompare(b.name));
  const slotByAccountId: Record<string, number | null> = {};
  stable.forEach((a, i) => {
    slotByAccountId[a.id] = i < MAX_PARTS ? i + 1 : null;
  });

  const drawn = assets.filter((a) => a.signedCents > 0).sort((a, b) => b.signedCents - a.signedCents);
  const totalCents = drawn.reduce((s, a) => s + a.signedCents, 0);
  if (totalCents === 0) return { totalCents: 0, parts: [], slotByAccountId };

  // More than MAX_PARTS: the largest MAX_PARTS-1 stay, the rest fold into one "Other".
  const kept = drawn.length > MAX_PARTS ? drawn.slice(0, MAX_PARTS - 1) : drawn;
  const folded = drawn.length > MAX_PARTS ? drawn.slice(MAX_PARTS - 1) : [];
  const raw: Omit<CompositionPart, "sharePercent">[] = kept.map((a) => ({
    key: a.id,
    accountId: a.id,
    name: a.name,
    cents: a.signedCents,
    slot: slotByAccountId[a.id],
  }));
  if (folded.length > 0) {
    raw.push({
      key: "other",
      accountId: null,
      name: "Other",
      cents: folded.reduce((s, a) => s + a.signedCents, 0),
      slot: null,
    });
    for (const a of folded) slotByAccountId[a.id] = null;
  }

  // Largest-remainder rounding so the printed shares add to exactly 100.
  const exact = raw.map((p) => (p.cents / totalCents) * 100);
  const floors = exact.map(Math.floor);
  let leftover = 100 - floors.reduce((s, v) => s + v, 0);
  const order = exact.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (const { i } of order) {
    if (leftover <= 0) break;
    floors[i] += 1;
    leftover -= 1;
  }

  return { totalCents, parts: raw.map((p, i) => ({ ...p, sharePercent: floors[i] })), slotByAccountId };
}
