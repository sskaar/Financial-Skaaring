"use client";

/**
 * "+" floating button + full-screen modal (docs/DESIGN.md §10.x) for adding
 * a new fund — a pure-CSS :target-activated overlay (no JS needed for
 * open/close), matching EditFundForm.tsx's same pattern; previously an
 * inline <details> section at the bottom of the page.
 *
 * The monthly contribution field defaults to 1/12 of whatever goal amount is
 * typed, recalculating live — but only until the household types into the
 * monthly field directly, after which their own value sticks (a "smart
 * default until touched" pattern, not a locked computed field). This needs
 * real client state (unlike the rest of this app's forms), since it's
 * genuinely deriving one field from another as the user types.
 */
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { DollarInput } from "../DollarInput";
import { createFundAction } from "./actions";
import { IconPicker } from "./IconPicker";

export function NewFundForm({ budgetMonthId }: { budgetMonthId: string }) {
  const [targetDollars, setTargetDollars] = useState("");
  const [monthlyDollars, setMonthlyDollars] = useState("");
  const [monthlyTouched, setMonthlyTouched] = useState(false);

  function handleTargetChange(next: string) {
    setTargetDollars(next);
    if (monthlyTouched) return;
    const target = parseFloat(next);
    setMonthlyDollars(Number.isFinite(target) && target > 0 ? (target / 12).toFixed(2) : "");
  }

  return (
    <>
      <a
        href="#new-fund"
        aria-label="Add a new fund"
        className="fab fixed bottom-24 right-4 z-30"
      >
        <Plus size={26} strokeWidth={2.5} />
      </a>

      <div
        id="new-fund"
        className="fixed inset-0 z-40 hidden items-center justify-center bg-overlay p-4 transition-opacity duration-150 starting:opacity-0 [&:target]:flex"
      >
        <div className="max-h-[90vh] w-full max-w-sm overflow-y-auto rounded-3xl border-2 border-line bg-card p-5 shadow-lg transition-all duration-200 ease-springy starting:scale-95 starting:opacity-0">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-extrabold text-ink">New Fund</h2>
            <a
              href="#"
              aria-label="Close"
              className="btn-icon"
            >
              <X size={18} strokeWidth={2} />
            </a>
          </div>

          <form action={createFundAction} noValidate className="flex flex-col gap-4">
            <input type="hidden" name="budgetMonthId" value={budgetMonthId} />

            <label className="flex flex-col gap-1 text-sm text-ink-soft">
              Name
              <input
                type="text"
                name="name"
                required
                placeholder="Christmas 2026"
                className="input placeholder:text-ink-soft"
              />
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="text-sm text-ink-soft">Icon</span>
              <IconPicker />
            </div>

            <label className="flex flex-col gap-1 text-sm text-ink-soft">
              Photo
              <input
                type="file"
                name="image"
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="input file:mr-3 file:rounded-full file:border-0 file:bg-accent-soft file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-accent"
              />
              <span className="text-xs text-ink-soft">Optional. A photo replaces the icon.</span>
            </label>

            <label className="flex flex-col gap-1 text-sm text-ink-soft">
              Goal amount
              <span className="flex items-center gap-1">
                $
                <DollarInput
                  name="targetDollars"
                  value={targetDollars}
                  onValueChange={handleTargetChange}
                  required
                  min="0"
                  className="min-h-11 w-28 input"
                />
              </span>
            </label>

            <label className="flex flex-col gap-1 text-sm text-ink-soft">
              Monthly contribution
              <span className="flex items-center gap-1">
                $
                <DollarInput
                  name="monthlyContributionDollars"
                  value={monthlyDollars}
                  onValueChange={(next) => {
                    setMonthlyDollars(next);
                    setMonthlyTouched(true);
                  }}
                  min="0"
                  placeholder="0.00"
                  className="min-h-11 w-28 input"
                />
              </span>
              <span className="text-xs text-ink-soft">Defaults to 1/12 of the goal amount. This can be changed.</span>
            </label>

            <button
              type="submit"
              className="btn btn-primary self-start"
            >
              Create fund
            </button>
          </form>
        </div>
      </div>
    </>
  );
}
