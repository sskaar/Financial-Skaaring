"use client";

/**
 * Category chooser for the card review flow (docs/DESIGN.md §9.3).
 *
 * Replaces a single <select> that held every option in the household (45
 * today) in one alphabetical scroll. Two ways in, because the two situations
 * are different:
 *
 *   - Browse: pick a group, then a line inside it. Two short taps, and the
 *     group colors match the ones on the dashboard/budget screens, so
 *     "Transportation" is the same amber everywhere.
 *   - Search: type any part of the path ("food gro"). Faster once you know
 *     what you want, and it spans levels so you don't have to remember
 *     whether "Groceries" is a line or a category under one.
 */
import { ChevronLeft, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { categoryClassesFor } from "@/server/budget/categoryColors";
import {
  categoryOptionPath,
  filterCategoryOptions,
  flattenCategoryOptions,
  type CategoryGroupNode,
  type CategoryOption,
} from "@/server/categorization/groupedCategoryOptions";

export function CategoryChooser({
  groups,
  onPick,
  onCancel,
}: {
  groups: CategoryGroupNode[];
  onPick: (option: CategoryOption) => void;
  onCancel: () => void;
}) {
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const allOptions = useMemo(() => flattenCategoryOptions(groups), [groups]);
  const matches = useMemo(() => filterCategoryOptions(allOptions, query), [allOptions, query]);

  const openGroup = openGroupId ? groups.find((g) => g.groupId === openGroupId) ?? null : null;
  const searching = query.trim().length > 0;

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center gap-2">
        {openGroup && !searching ? (
          <button
            type="button"
            onClick={() => setOpenGroupId(null)}
            className="btn-icon shrink-0"
            aria-label="Back to all groups"
          >
            <ChevronLeft size={18} strokeWidth={2.5} />
          </button>
        ) : null}
        <h3 className="font-display text-base font-extrabold text-ink">
          {searching ? "Search results" : openGroup ? openGroup.groupName : "Choose a category"}
        </h3>
        <button type="button" onClick={onCancel} className="btn btn-secondary btn-sm ml-auto shrink-0">
          Cancel
        </button>
      </div>

      <div className="relative">
        <Search
          size={16}
          strokeWidth={2}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft"
        />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search categories"
          aria-label="Search categories"
          className="input w-full pl-9"
        />
      </div>

      <div className="-mx-1 flex-1 overflow-y-auto px-1">
        {searching ? (
          matches.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-soft">No categories match that.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {matches.map((option) => (
                <li key={option.key}>
                  <OptionButton option={option} onPick={onPick} showFullPath />
                </li>
              ))}
            </ul>
          )
        ) : openGroup ? (
          <ul className="flex flex-col gap-1.5">
            {openGroup.lines.map((line) => (
              <li key={line.lineId} className="flex flex-col gap-1.5">
                <OptionButton option={line.lineOption} onPick={onPick} />
                {line.itemCategories.length > 0 && (
                  // Indented so a finer item category reads as living *inside*
                  // the line above it, not as a sibling of it.
                  <ul className="ml-4 flex flex-col gap-1.5 border-l-2 border-line pl-3">
                    {line.itemCategories.map((option) => (
                      <li key={option.key}>
                        <OptionButton option={option} onPick={onPick} subtle />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {groups.map((group) => {
              const category = categoryClassesFor(group.groupName);
              return (
                <li key={group.groupId}>
                  <button
                    type="button"
                    onClick={() => setOpenGroupId(group.groupId)}
                    className={`flex w-full flex-col gap-1 rounded-2xl border-2 border-line p-3 text-left transition-transform active:scale-[0.98] motion-reduce:transition-none ${category.band}`}
                  >
                    <span className={`h-3 w-3 rounded-full ${category.dot}`} />
                    <span className={`font-display text-sm font-extrabold ${category.text}`}>
                      {group.groupName}
                    </span>
                    <span className="text-xs text-ink-soft">
                      {group.lines.length} line{group.lines.length === 1 ? "" : "s"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function OptionButton({
  option,
  onPick,
  showFullPath = false,
  subtle = false,
}: {
  option: CategoryOption;
  onPick: (option: CategoryOption) => void;
  showFullPath?: boolean;
  subtle?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(option)}
      className={`flex min-h-11 w-full items-center rounded-xl border-2 border-line px-3 py-2 text-left text-sm transition-transform active:scale-[0.98] motion-reduce:transition-none ${
        subtle ? "bg-surface text-ink-soft" : "bg-card font-semibold text-ink"
      }`}
    >
      {showFullPath ? categoryOptionPath(option) : option.label}
    </button>
  );
}
