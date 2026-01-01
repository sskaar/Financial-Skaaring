import { describe, expect, it } from "vitest";
import {
  buildCategoryGroups,
  categoryOptionPath,
  filterCategoryOptions,
  flattenCategoryOptions,
  type CategoryPickerSource,
} from "../groupedCategoryOptions";

const food = { id: "g1", name: "Food" };
const transport = { id: "g2", name: "Transportation" };

const groceries = { id: "l1", name: "Groceries", group: food };
const restaurants = { id: "l2", name: "Restaurants", group: food };
const fuel = { id: "l3", name: "Fuel", group: transport };

const source: CategoryPickerSource = {
  budgetLines: [restaurants, fuel, groceries],
  itemCategories: [
    { id: "c2", name: "Produce", budgetLine: groceries },
    { id: "c1", name: "Dairy", budgetLine: groceries },
  ],
};

describe("buildCategoryGroups", () => {
  it("nests lines under their group and item categories under their line", () => {
    const groups = buildCategoryGroups(source);

    expect(groups.map((g) => g.groupName)).toEqual(["Food", "Transportation"]);
    const foodGroup = groups[0]!;
    expect(foodGroup.lines.map((l) => l.lineName)).toEqual(["Groceries", "Restaurants"]);
    expect(foodGroup.lines[0]!.itemCategories.map((c) => c.label)).toEqual(["Dairy", "Produce"]);
    expect(foodGroup.lines[1]!.itemCategories).toEqual([]);
  });

  it("sorts alphabetically at every level so options never move between renders", () => {
    // The household taps through a stack of cards; a category that shifts
    // position between two transactions invites mis-taps.
    const groups = buildCategoryGroups(source);
    const names = groups.map((g) => g.groupName);
    expect(names).toEqual([...names].sort());
    for (const group of groups) {
      const lines = group.lines.map((l) => l.lineName);
      expect(lines).toEqual([...lines].sort());
    }
  });

  it("builds keys that review/actions.ts can parse back", () => {
    const groups = buildCategoryGroups(source);
    const line = groups[0]!.lines[0]!;
    expect(line.lineOption.key).toBe("budget_line:l1");
    expect(line.itemCategories[0]!.key).toBe("item_category:c1");
  });

  it("skips an item category whose budget line isn't present", () => {
    // Nothing in the tree could reach it, and inventing a parent would show
    // the household a category they cannot actually assign to.
    const orphaned: CategoryPickerSource = {
      budgetLines: [groceries],
      itemCategories: [{ id: "c9", name: "Ghost", budgetLine: { id: "missing", name: "Gone", group: food } }],
    };
    const groups = buildCategoryGroups(orphaned);
    expect(flattenCategoryOptions(groups).some((o) => o.label === "Ghost")).toBe(false);
  });

  it("handles an empty source", () => {
    expect(buildCategoryGroups({ budgetLines: [], itemCategories: [] })).toEqual([]);
  });
});

describe("flattenCategoryOptions", () => {
  it("includes both the line itself and each of its item categories", () => {
    const options = flattenCategoryOptions(buildCategoryGroups(source));
    // 3 lines + 2 item categories
    expect(options).toHaveLength(5);
    expect(options.map((o) => o.key)).toContain("budget_line:l1");
    expect(options.map((o) => o.key)).toContain("item_category:c1");
  });
});

describe("filterCategoryOptions", () => {
  const options = flattenCategoryOptions(buildCategoryGroups(source));

  it("returns nothing for a blank query", () => {
    // The caller shows the browsable tree instead; returning everything would
    // recreate the flat 45-item list this module exists to replace.
    expect(filterCategoryOptions(options, "")).toEqual([]);
    expect(filterCategoryOptions(options, "   ")).toEqual([]);
  });

  it("matches across group, line, and category without knowing the hierarchy", () => {
    const hits = filterCategoryOptions(options, "food gro");
    expect(hits.map((o) => o.key)).toContain("budget_line:l1");
  });

  it("requires every term to match, not just one", () => {
    expect(filterCategoryOptions(options, "food fuel")).toEqual([]);
  });

  it("is case-insensitive", () => {
    expect(filterCategoryOptions(options, "PRODUCE").map((o) => o.label)).toEqual(["Produce"]);
  });

  it("finds an item category by its own name alone", () => {
    expect(filterCategoryOptions(options, "dairy").map((o) => o.key)).toEqual(["item_category:c1"]);
  });
});

describe("categoryOptionPath", () => {
  it("renders the full path, including the item category when there is one", () => {
    const options = flattenCategoryOptions(buildCategoryGroups(source));
    const line = options.find((o) => o.key === "budget_line:l1")!;
    const item = options.find((o) => o.key === "item_category:c1")!;
    expect(categoryOptionPath(line)).toBe("Food / Groceries");
    expect(categoryOptionPath(item)).toBe("Food / Groceries / Dairy");
  });
});
