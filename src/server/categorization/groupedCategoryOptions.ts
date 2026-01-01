/**
 * Reshapes the flat category-picker data (reviewQueue.ts's
 * `listCategoryPickerOptions`) into the group -> line -> item-category tree
 * the Review flow actually navigates (docs/DESIGN.md §9.3).
 *
 * WHY: the picker was a single <select> holding every option in the household
 * — 45 of them today — in one alphabetical scroll. Categorizing one
 * transaction meant scanning a list where "Food / Groceries" and
 * "Transportation / Fuel" sat side by side with no structure. The same
 * options arranged as groups turn that scan into two short, obvious choices.
 *
 * Deliberately pure and Prisma-free (it takes plain structural types, not
 * Prisma model types) for two reasons: it is unit-testable without a DB, and
 * a Client Component can import it — a module that pulled in `@/server/db`
 * could not cross that boundary.
 */

import type { ChosenCategory } from "./types";

/** The `key` a chosen option submits — parsed back by `parseCategoryChoiceKey` below. */
export type CategoryChoiceKey = `budget_line:${string}` | `item_category:${string}`;

export interface CategoryOption {
  key: CategoryChoiceKey;
  /** The most specific name — an item category's own name, or the line's. */
  label: string;
  groupName: string;
  lineName: string;
  /** Present only for item-category options. */
  itemCategoryName?: string;
  /** Precomputed lowercase haystack, so filtering never re-derives it per keystroke. */
  searchText: string;
}

export interface CategoryLineNode {
  lineId: string;
  lineName: string;
  /** Choosing the budget line itself, without a finer item category. */
  lineOption: CategoryOption;
  itemCategories: CategoryOption[];
}

export interface CategoryGroupNode {
  groupId: string;
  groupName: string;
  lines: CategoryLineNode[];
}

/** Minimal structural shape of what `listCategoryPickerOptions` returns. */
export interface CategoryPickerSource {
  itemCategories: ReadonlyArray<{
    id: string;
    name: string;
    budgetLine: { id: string; name: string; group: { id: string; name: string } };
  }>;
  budgetLines: ReadonlyArray<{
    id: string;
    name: string;
    group: { id: string; name: string };
  }>;
}

function searchTextFor(parts: ReadonlyArray<string>): string {
  return parts.join(" ").toLowerCase();
}

/**
 * Builds the group tree. Ordering is alphabetical at every level so the
 * picker's layout is stable between renders and between transactions — a
 * category must not move position while the household is tapping through a
 * stack of cards.
 */
export function buildCategoryGroups(source: CategoryPickerSource): CategoryGroupNode[] {
  const groups = new Map<string, CategoryGroupNode>();
  const lines = new Map<string, CategoryLineNode>();

  for (const line of source.budgetLines) {
    let group = groups.get(line.group.id);
    if (!group) {
      group = { groupId: line.group.id, groupName: line.group.name, lines: [] };
      groups.set(line.group.id, group);
    }

    const node: CategoryLineNode = {
      lineId: line.id,
      lineName: line.name,
      lineOption: {
        key: `budget_line:${line.id}`,
        label: line.name,
        groupName: line.group.name,
        lineName: line.name,
        searchText: searchTextFor([line.group.name, line.name]),
      },
      itemCategories: [],
    };
    lines.set(line.id, node);
    group.lines.push(node);
  }

  for (const itemCategory of source.itemCategories) {
    // An ItemCategory whose BudgetLine isn't in `budgetLines` has no place to
    // hang in the tree. Skipping it (rather than inventing a synthetic parent)
    // keeps the picker showing only categories that are actually reachable.
    const line = lines.get(itemCategory.budgetLine.id);
    if (!line) continue;

    line.itemCategories.push({
      key: `item_category:${itemCategory.id}`,
      label: itemCategory.name,
      groupName: itemCategory.budgetLine.group.name,
      lineName: itemCategory.budgetLine.name,
      itemCategoryName: itemCategory.name,
      searchText: searchTextFor([
        itemCategory.budgetLine.group.name,
        itemCategory.budgetLine.name,
        itemCategory.name,
      ]),
    });
  }

  const byName = (a: string, b: string) => a.localeCompare(b);
  const result = [...groups.values()].sort((a, b) => byName(a.groupName, b.groupName));
  for (const group of result) {
    group.lines.sort((a, b) => byName(a.lineName, b.lineName));
    for (const line of group.lines) {
      line.itemCategories.sort((a, b) => byName(a.label, b.label));
    }
  }
  return result;
}

/** Every selectable option, flattened — the search index and the "how many are there" count. */
export function flattenCategoryOptions(groups: ReadonlyArray<CategoryGroupNode>): CategoryOption[] {
  const out: CategoryOption[] = [];
  for (const group of groups) {
    for (const line of group.lines) {
      out.push(line.lineOption);
      out.push(...line.itemCategories);
    }
  }
  return out;
}

/**
 * Filters options by a free-text query. Every whitespace-separated term must
 * appear somewhere in the option's group/line/category text — so "food gro"
 * finds "Food / Groceries" without the household needing to know whether
 * "Groceries" is a budget line or an item category underneath one.
 *
 * A blank query returns nothing rather than everything: the caller shows the
 * browsable group tree in that case, and returning all 45 options would
 * recreate exactly the flat list this whole module exists to replace.
 */
export function filterCategoryOptions(
  options: ReadonlyArray<CategoryOption>,
  query: string,
): CategoryOption[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  return options.filter((option) => terms.every((term) => option.searchText.includes(term)));
}

/** Human-readable "Group / Line / Category" path for a chosen option. */
export function categoryOptionPath(option: CategoryOption): string {
  return option.itemCategoryName
    ? `${option.groupName} / ${option.lineName} / ${option.itemCategoryName}`
    : `${option.groupName} / ${option.lineName}`;
}

/** Inverse of a CategoryOption's `key`: the category a picker choice stands for, or null if the key is malformed. */
export function parseCategoryChoiceKey(key: string): ChosenCategory | null {
  const separatorIndex = key.indexOf(":");
  if (separatorIndex === -1) return null;
  const type = key.slice(0, separatorIndex);
  const id = key.slice(separatorIndex + 1);
  if (!id) return null;
  if (type === "item_category") return { type: "item_category", itemCategoryId: id };
  if (type === "budget_line") return { type: "budget_line", budgetLineId: id };
  return null;
}
