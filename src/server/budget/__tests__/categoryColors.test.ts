import { describe, expect, it } from "vitest";
import {
  CATEGORY_CLASSES,
  CATEGORY_COLOR_KEYS,
  categoryClassesFor,
  categoryColorFor,
} from "../categoryColors";

describe("categoryColorFor", () => {
  it("is deterministic — the same name always yields the same color", () => {
    // The whole point of deriving rather than storing: a group must not change
    // color between the dashboard and the budget screen, or between requests.
    const first = categoryColorFor("Miscellaneous Spending");
    for (let i = 0; i < 50; i++) {
      expect(categoryColorFor("Miscellaneous Spending")).toBe(first);
    }
  });

  it("ignores casing and surrounding whitespace", () => {
    expect(categoryColorFor("  FOOD ")).toBe(categoryColorFor("food"));
    expect(categoryColorFor("Custom Group")).toBe(categoryColorFor("custom group"));
  });

  it("gives the common budget categories their intended hues", () => {
    expect(categoryColorFor("Food")).toBe("green");
    expect(categoryColorFor("Health")).toBe("teal");
    expect(categoryColorFor("Transportation")).toBe("amber");
    expect(categoryColorFor("Giving")).toBe("violet");
  });

  it("always returns a key that exists in the palette, for arbitrary names", () => {
    const names = [
      "",
      " ",
      "A",
      "zzzzzzzzzzzzzzzzzzzz",
      "Café & Bar",
      "123",
      "Fuel",
      "Food",
      "Fun",
      "🏠 House",
      "a".repeat(500),
    ];
    for (const name of names) {
      const key = categoryColorFor(name);
      expect(CATEGORY_COLOR_KEYS).toContain(key);
      expect(CATEGORY_CLASSES[key]).toBeDefined();
    }
  });

  it("spreads short, similar names across different colors", () => {
    // Budget group names are short and often share a prefix; a weak hash would
    // bucket these together and the screen would read as one color.
    const similar = ["Food", "Fuel", "Fun", "Fees", "Farm", "Film"];
    const distinct = new Set(similar.map(categoryColorFor));
    expect(distinct.size).toBeGreaterThan(1);
  });

  it("exposes literal Tailwind classes, never interpolated ones", () => {
    // Tailwind only emits CSS for class names it can find as complete literals
    // in source, so a constructed `bg-cat-${key}` would silently produce no
    // color at all. Guard the shape these must keep.
    for (const key of CATEGORY_COLOR_KEYS) {
      const classes = CATEGORY_CLASSES[key];
      expect(classes.band).toBe(`bg-cat-${key}-soft`);
      expect(classes.text).toBe(`text-cat-${key}`);
      expect(classes.dot).toBe(`bg-cat-${key}`);
    }
  });

  it("categoryClassesFor matches categoryColorFor", () => {
    expect(categoryClassesFor("Food")).toBe(CATEGORY_CLASSES[categoryColorFor("Food")]);
  });
});
