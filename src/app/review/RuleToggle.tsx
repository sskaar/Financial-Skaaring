"use client";

import { Switch } from "../Switch";

/**
 * "Always sort this merchant here" switch, shared by the review card and the Transactions sheet.
 * Defaults on after a category change (§9.2) and off for a plain accept, but is always switchable:
 * a merchant like Target spans many categories and shouldn't be pinned to one.
 */
export function RuleToggle({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <div className="mt-3 flex items-center gap-3 rounded-2xl border-2 border-line bg-surface px-3 py-2.5">
      <Switch checked={checked} onChange={onChange} label="Always sort this merchant into this category" />
      <span className="text-sm font-semibold text-ink">Always sort here</span>
    </div>
  );
}
