/**
 * Category identity colors for budget groups (presentation only — no schema
 * field, no user-facing setting, nothing stored).
 *
 * WHY NOT A STORED COLUMN: a group's color is pure wayfinding ("which section
 * am I looking at"), not data the household ever needs to set or that anything
 * computes from. Deriving it keeps docs/DESIGN.md §6's data model untouched
 * and avoids a migration plus a color-picker UI for zero functional gain.
 *
 * WHY NOT THE STATUS SCALE: good/caution/over (lineStatus.ts) mean STATE and
 * change as the month progresses. These mean IDENTITY and never change. The
 * two are deliberately disjoint palettes so a green "Health" header can't be
 * misread as "Health is on track" — see the note in globals.css.
 *
 * Deterministic and pure, per CLAUDE.md rule 8: the same group name always
 * yields the same color, in any process, with no ordering or DB dependency.
 * That matters because groups render across several screens (dashboard,
 * budget) and a group that changed color between them would be actively
 * confusing.
 */

export const CATEGORY_COLOR_KEYS = [
  "clay",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "plum",
  "sand",
] as const;

export type CategoryColorKey = (typeof CATEGORY_COLOR_KEYS)[number];

/**
 * Sensible hues for the category names an EveryDollar-style budget almost
 * always contains, so a default budget reads intuitively (Food green, Health
 * teal) rather than arbitrarily. Matched case-insensitively on the whole
 * name. Anything not listed — including every custom group — falls through to
 * the hash below, so this map is a nicety, never a requirement.
 */
const NAMED_CATEGORY_COLORS: Readonly<Record<string, CategoryColorKey>> = {
  giving: "violet",
  savings: "teal",
  housing: "sand",
  home: "sand",
  utilities: "blue",
  food: "green",
  groceries: "green",
  transportation: "amber",
  transport: "amber",
  health: "teal",
  insurance: "blue",
  personal: "plum",
  lifestyle: "violet",
  entertainment: "violet",
  debt: "clay",
  education: "blue",
  childcare: "plum",
  pets: "amber",
};

/**
 * FNV-1a. Chosen over `String.prototype.hashCode`-style ad-hoc sums because
 * it distributes short, similar strings ("Food" / "Fuel") across different
 * buckets well, which is exactly the case here — budget group names are short
 * and often share a prefix. Operates on the normalized name so casing or
 * padding can't move a group to a different color.
 */
function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    // >>> 0 keeps this in unsigned 32-bit space; Math.imul does the 32-bit
    // multiply without JS's float64 precision loss on large products.
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function normalize(name: string): string {
  return name.trim().toLowerCase();
}

/** The stable identity color for a budget group, by name. */
export function categoryColorFor(groupName: string): CategoryColorKey {
  const normalized = normalize(groupName);

  const named = NAMED_CATEGORY_COLORS[normalized];
  if (named) return named;

  const index = fnv1aHash(normalized) % CATEGORY_COLOR_KEYS.length;
  return CATEGORY_COLOR_KEYS[index]!;
}

/**
 * Literal Tailwind class strings per color key.
 *
 * These MUST be written out in full rather than built by interpolation
 * (`bg-cat-${key}`): Tailwind scans source text for complete class names, so
 * a constructed string generates no CSS at all and the color silently renders
 * as nothing.
 */
export interface CategoryClasses {
  /** Tinted header band behind the group title. */
  readonly band: string;
  /** Saturated text color for the group title. */
  readonly text: string;
  /** Solid swatch/dot in the saturated color. */
  readonly dot: string;
}

export const CATEGORY_CLASSES: Readonly<Record<CategoryColorKey, CategoryClasses>> = {
  clay: { band: "bg-cat-clay-soft", text: "text-cat-clay", dot: "bg-cat-clay" },
  amber: { band: "bg-cat-amber-soft", text: "text-cat-amber", dot: "bg-cat-amber" },
  green: { band: "bg-cat-green-soft", text: "text-cat-green", dot: "bg-cat-green" },
  teal: { band: "bg-cat-teal-soft", text: "text-cat-teal", dot: "bg-cat-teal" },
  blue: { band: "bg-cat-blue-soft", text: "text-cat-blue", dot: "bg-cat-blue" },
  violet: { band: "bg-cat-violet-soft", text: "text-cat-violet", dot: "bg-cat-violet" },
  plum: { band: "bg-cat-plum-soft", text: "text-cat-plum", dot: "bg-cat-plum" },
  sand: { band: "bg-cat-sand-soft", text: "text-cat-sand", dot: "bg-cat-sand" },
};

/** Convenience: the class bundle for a group, by name. */
export function categoryClassesFor(groupName: string): CategoryClasses {
  return CATEGORY_CLASSES[categoryColorFor(groupName)];
}
