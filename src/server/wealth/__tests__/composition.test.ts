import { describe, expect, it } from "vitest";
import { composeAssets, MAX_PARTS } from "../composition";

const acct = (id: string, name: string, signedCents: number) => ({ id, name, signedCents });

describe("composeAssets", () => {
  it("splits money held by account, largest first, shares summing to 100", () => {
    const c = composeAssets([acct("a", "Alpha", 300), acct("b", "Beta", 100), acct("c", "Gamma", 100)]);
    expect(c.totalCents).toBe(500);
    expect(c.parts.map((p) => p.name)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(c.parts.map((p) => p.sharePercent)).toEqual([60, 20, 20]);
  });

  it("rounds shares so they still add to exactly 100", () => {
    const c = composeAssets([acct("a", "A", 1), acct("b", "B", 1), acct("c", "C", 1)]);
    expect(c.parts.reduce((s, p) => s + p.sharePercent, 0)).toBe(100);
  });

  it("leaves out money owed and draws nothing for a $0 account", () => {
    const c = composeAssets([acct("a", "Checking", 1000), acct("card", "Card", -640), acct("z", "Crypto", 0)]);
    expect(c.totalCents).toBe(1000);
    expect(c.parts).toHaveLength(1);
    expect(c.parts[0].sharePercent).toBe(100);
    expect(c.slotByAccountId.card).toBeUndefined();
    expect(c.slotByAccountId.z).toBeDefined(); // the $0 account still has a swatch for lists
  });

  it("gives each account a fixed slot by name, so colors never depend on size", () => {
    const before = composeAssets([acct("b", "Beta", 100), acct("a", "Alpha", 900)]);
    const after = composeAssets([acct("b", "Beta", 5000), acct("a", "Alpha", 10)]);
    expect(after.slotByAccountId).toEqual(before.slotByAccountId);
    expect(before.slotByAccountId.a).toBe(1);
    expect(before.slotByAccountId.b).toBe(2);
  });

  it("folds the smallest into Other past the cap, keeping the total whole", () => {
    const many = Array.from({ length: MAX_PARTS + 2 }, (_, i) => acct(`id${i}`, `Acct ${i}`, (i + 1) * 100));
    const c = composeAssets(many);
    expect(c.parts).toHaveLength(MAX_PARTS);
    const other = c.parts[c.parts.length - 1];
    expect(other.name).toBe("Other");
    expect(other.slot).toBeNull();
    expect(c.parts.reduce((s, p) => s + p.cents, 0)).toBe(c.totalCents);
    expect(c.parts.reduce((s, p) => s + p.sharePercent, 0)).toBe(100);
  });

  it("is empty when nothing is held", () => {
    expect(composeAssets([acct("card", "Card", -5)]).parts).toEqual([]);
    expect(composeAssets([]).totalCents).toBe(0);
  });
});
